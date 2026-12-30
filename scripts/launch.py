#!/usr/bin/env python3
"""Start a private local Chronicle database and server, then open the UI."""
import fcntl
import getpass
import os
from pathlib import Path
import secrets
import signal
import subprocess
import sys
import time
from urllib.parse import quote
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / 'data' / 'desktop'
PGDATA = DATA / 'postgres'
PASSWORD = DATA / 'password'
LOG = DATA / 'launch.log'
SERVER_PID = DATA / 'server.pid'
RUNTIME = ROOT / '.runtime' / 'postgres'
PG_BIN = RUNTIME / 'usr' / 'lib' / 'postgresql' / '18' / 'bin'
PG_SHARE = RUNTIME / 'usr' / 'share' / 'postgresql' / '18'
SERVER = ROOT / 'target' / 'debug' / 'chronicle'
PG_PORT = 55439
APP_PORT = 18081
URL = f'http://127.0.0.1:{APP_PORT}'


def error(message):
    message = f'{message}\n\nDetails: {LOG}'
    try:
        subprocess.Popen(['zenity', '--error', '--title=Chronicle could not start', '--text', message], start_new_session=True)
    except OSError:
        print(message, file=sys.stderr)


def call(args, env, log):
    subprocess.run([str(arg) for arg in args], cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT, check=True)


def ready():
    try:
        with urlopen(f'{URL}/api/years', timeout=1) as response:
            return response.status == 200
    except Exception:
        return False


def server_process():
    """Identify our server, including a running binary replaced by a build."""
    try:
        pid = int(SERVER_PID.read_text().strip())
        actual = os.readlink(f'/proc/{pid}/exe')
        deleted = actual.endswith(' (deleted)')
        executable = actual.removesuffix(' (deleted)')
        if executable == str(SERVER.resolve(strict=True)):
            return pid, deleted
    except (OSError, ValueError):
        pass
    return None


def running_server():
    return server_process() is not None


def stop_server():
    existing = server_process()
    if not existing:
        return
    os.kill(existing[0], signal.SIGTERM)
    for _ in range(50):
        if not running_server():
            return
        time.sleep(0.1)
    raise RuntimeError('Chronicle did not stop. The database was left running.')


def stop():
    if not DATA.exists():
        return
    with (DATA / 'launch.lock').open('w') as lock, LOG.open('a') as log:
        fcntl.flock(lock, fcntl.LOCK_EX)
        stop_server()
        SERVER_PID.unlink(missing_ok=True)
        if (PGDATA / 'PG_VERSION').exists():
            env = os.environ.copy()
            lib = str(RUNTIME / 'usr' / 'lib' / 'x86_64-linux-gnu')
            env['LD_LIBRARY_PATH'] = lib + (':' + env['LD_LIBRARY_PATH'] if env.get('LD_LIBRARY_PATH') else '')
            if subprocess.run([str(PG_BIN / 'pg_ctl'), '-D', str(PGDATA), 'status'], env=env, stdout=log, stderr=subprocess.STDOUT).returncode == 0:
                call([PG_BIN / 'pg_ctl', '-D', PGDATA, '-m', 'fast', '-w', 'stop'], env, log)


def main():
    DATA.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chmod(DATA, 0o700)
    with (DATA / 'launch.lock').open('w') as lock, LOG.open('a') as log:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if not SERVER.is_file():
            raise RuntimeError(f'The compiled Chronicle server is missing: {SERVER}')
        if not (PG_BIN / 'pg_ctl').is_file():
            raise RuntimeError('The bundled PostgreSQL runtime is missing. Reinstall the Chronicle launcher.')
        env = os.environ.copy()
        lib = str(RUNTIME / 'usr' / 'lib' / 'x86_64-linux-gnu')
        env['LD_LIBRARY_PATH'] = lib + (':' + env['LD_LIBRARY_PATH'] if env.get('LD_LIBRARY_PATH') else '')
        if not PGDATA.exists():
            if not PASSWORD.exists():
                fd = os.open(PASSWORD, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                with os.fdopen(fd, 'w') as password_file:
                    password_file.write(secrets.token_urlsafe(32) + '\n')
            call([PG_BIN / 'initdb', '-D', PGDATA, '-L', PG_SHARE, '--auth-local=peer', '--auth-host=scram-sha-256', f'--pwfile={PASSWORD}', '--encoding=UTF8', '--no-locale'], env, log)
        elif not PASSWORD.is_file():
            raise RuntimeError('Database password file is missing; refusing to replace the existing database.')
        if subprocess.run([str(PG_BIN / 'pg_ctl'), '-D', str(PGDATA), 'status'], env=env, stdout=log, stderr=subprocess.STDOUT).returncode != 0:
            call([PG_BIN / 'pg_ctl', '-D', PGDATA, '-l', DATA / 'postgres.log', '-o', f'-p {PG_PORT} -h 127.0.0.1 -k {DATA}', '-w', 'start'], env, log)
        existing = server_process()
        if existing and existing[1]:
            stop_server()
        if not running_server():
            if ready():
                raise RuntimeError(f'Port {APP_PORT} is already in use. Refusing to open an unknown service.')
            username = quote(getpass.getuser(), safe='')
            password = quote(PASSWORD.read_text().strip(), safe='')
            env['DATABASE_URL'] = f'postgres://{username}:{password}@127.0.0.1:{PG_PORT}/postgres'
            env['CHRONICLE_IMAGES'] = str(ROOT / 'data' / 'images')
            env['PORT'] = str(APP_PORT)
            process = subprocess.Popen([str(SERVER)], cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
            SERVER_PID.write_text(str(process.pid))
        else:
            process = None
        for _ in range(100):
            if ready():
                break
            if process is not None and process.poll() is not None:
                raise RuntimeError('The Chronicle server stopped during startup. Check the log for the cause.')
            time.sleep(0.1)
        else:
            raise RuntimeError('The Chronicle server did not become ready in time.')
        subprocess.Popen(['xdg-open', URL], cwd=ROOT, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)


if __name__ == '__main__':
    try:
        stop() if sys.argv[1:] == ['--stop'] else main()
    except Exception as exc:
        error(str(exc))
        sys.exit(1)
