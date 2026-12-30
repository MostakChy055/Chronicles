use axum::{extract::{DefaultBodyLimit, Multipart, Path, Query, State, WebSocketUpgrade, ws::{Message, WebSocket}}, http::{header, HeaderMap, StatusCode}, response::{IntoResponse, Response}, routing::{get, patch, post}, Json, Router};
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{postgres::PgPoolOptions, PgPool, Row};
use std::{collections::HashMap, env, net::SocketAddr, path::PathBuf, sync::Arc};
use tokio::{fs, sync::broadcast};
use tower_http::services::ServeDir;
use uuid::Uuid;

#[derive(Clone)] struct App { db: PgPool, updates: broadcast::Sender<String>, images: Arc<PathBuf> }
#[derive(Debug)] struct ApiError(StatusCode, String);
impl IntoResponse for ApiError { fn into_response(self) -> Response { (self.0, Json(json!({"error": self.1}))).into_response() } }
type Result<T> = std::result::Result<T, ApiError>;
fn bad(message: &str) -> ApiError { ApiError(StatusCode::BAD_REQUEST, message.into()) }
fn internal(e: impl std::fmt::Display) -> ApiError { eprintln!("server error: {e}"); ApiError(StatusCode::INTERNAL_SERVER_ERROR, "The server could not complete the request".into()) }
fn db_error(e: sqlx::Error) -> ApiError { if let sqlx::Error::Database(ref db) = e { if db.is_foreign_key_violation() || db.is_check_violation() || db.is_unique_violation() { return ApiError(StatusCode::CONFLICT,"The change conflicts with existing data".into()); } } internal(e) }
fn announce(app: &App, kind: &str, id: impl Serialize, year: Option<i32>) { let _ = app.updates.send(json!({"type":kind,"id":id,"year":year}).to_string()); }
fn same_origin(headers: &HeaderMap) -> Result<()> { if let Some(origin) = headers.get(header::ORIGIN) { let origin = origin.to_str().map_err(|_| bad("Invalid Origin"))?; let host = headers.get(header::HOST).and_then(|v|v.to_str().ok()).ok_or_else(|| bad("Missing Host"))?; if origin != format!("http://{host}") { return Err(ApiError(StatusCode::FORBIDDEN,"Cross-origin requests are not allowed".into())); } } Ok(()) }
async fn socket(ws: WebSocketUpgrade, State(app): State<App>, headers: HeaderMap) -> Result<Response> { same_origin(&headers)?; Ok(ws.on_upgrade(move |s| socket_loop(s, app))) }
async fn socket_loop(mut socket: WebSocket, app: App) { let mut rx = app.updates.subscribe(); loop { tokio::select! { msg = rx.recv() => match msg { Ok(s) => if socket.send(Message::Text(s)).await.is_err(){break}, Err(broadcast::error::RecvError::Lagged(_)) => if socket.send(Message::Text(json!({"type":"resync"}).to_string())).await.is_err(){break}, Err(_) => break }, incoming = socket.recv() => match incoming { Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break, _ => {} } } } }
async fn stats(State(app):State<App>)->Result<Json<Value>> { let r=sqlx::query("SELECT (SELECT count(*) FROM years) years,(SELECT count(*) FROM events) events,(SELECT count(*) FROM connections) connections").fetch_one(&app.db).await.map_err(db_error)?; Ok(Json(json!({"years":r.get::<i64,_>("years"),"events":r.get::<i64,_>("events"),"connections":r.get::<i64,_>("connections")}))) }
#[derive(Deserialize, Default)] struct YearQuery { after: Option<i32>, before: Option<i32>, around: Option<i32>, search: Option<String> }
async fn years(State(app): State<App>, Query(q):Query<YearQuery>) -> Result<Json<Value>> {
    if let Some(term)=q.search {
        if term.len()>4 || !term.chars().all(|c| c.is_ascii_digit()) { return Err(bad("Search must contain up to four digits")); }
        let rows=sqlx::query("SELECT year FROM years WHERE year::text LIKE $1 ORDER BY year LIMIT 20").bind(format!("{}%",term)).fetch_all(&app.db).await.map_err(db_error)?;
        return Ok(Json(json!({"years":rows.iter().map(|r|r.get::<i32,_>("year")).collect::<Vec<_>>()})));
    }
    if [q.after,q.before,q.around].iter().filter(|v|v.is_some()).count()>1 {return Err(bad("Choose one cursor"));}
    let mut tx=app.db.begin().await.map_err(db_error)?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY").execute(&mut *tx).await.map_err(db_error)?;
    let rows=if let Some(cursor)=q.before {
        sqlx::query("SELECT year FROM (SELECT year FROM years WHERE year < $1 ORDER BY year DESC LIMIT 20) previous ORDER BY year").bind(cursor).fetch_all(&mut *tx).await
    }else if let Some(cursor)=q.after {
        sqlx::query("SELECT year FROM years WHERE year > $1 ORDER BY year LIMIT 20").bind(cursor).fetch_all(&mut *tx).await
    }else if let Some(target)=q.around {
        sqlx::query("SELECT year FROM ((SELECT year FROM years WHERE year < $1 ORDER BY year DESC LIMIT 10) UNION ALL (SELECT year FROM years WHERE year >= $1 ORDER BY year LIMIT 10)) surrounding ORDER BY year").bind(target).fetch_all(&mut *tx).await
    }else{sqlx::query("SELECT year FROM years ORDER BY year LIMIT 20").fetch_all(&mut *tx).await}.map_err(db_error)?;
    let values:Vec<i32>=rows.iter().map(|r|r.get("year")).collect();
    let (previous,next)=if let (Some(first),Some(last))=(values.first(),values.last()){
        let row=sqlx::query("SELECT EXISTS(SELECT 1 FROM years WHERE year < $1) AS previous, EXISTS(SELECT 1 FROM years WHERE year > $2) AS next").bind(first).bind(last).fetch_one(&mut *tx).await.map_err(db_error)?;
        (row.get::<bool,_>("previous"),row.get::<bool,_>("next"))
    }else{(false,false)};
    tx.commit().await.map_err(db_error)?;
    Ok(Json(json!({"years":values,"has_previous":previous,"has_next":next})))
}
#[derive(Deserialize)] struct ReviewDate { date: String }
async fn daily_review(State(app):State<App>, headers:HeaderMap, Json(q):Json<ReviewDate>) -> Result<Json<Value>> {
    same_origin(&headers)?;
    let date=NaiveDate::parse_from_str(&q.date,"%Y-%m-%d").map_err(|_|bad("Invalid review date"))?;
    if date.format("%Y-%m-%d").to_string()!=q.date {return Err(bad("Invalid review date"));}
    // A completed choice remains stable even if new years are added later that day.
    // If its final event was removed, select another year that still has events.
    let mut tx=app.db.begin().await.map_err(db_error)?;
    let existing=sqlx::query("SELECT year FROM daily_reviews WHERE review_date=$1::date AND EXISTS (SELECT 1 FROM events WHERE events.year=daily_reviews.year)").bind(&q.date).fetch_optional(&mut *tx).await.map_err(db_error)?;
    let year=if let Some(row)=existing {Some(row.get::<i32,_>("year"))}else{
        sqlx::query("INSERT INTO daily_reviews(review_date,year) SELECT $1::date,year FROM (SELECT DISTINCT year FROM events) eligible ORDER BY random() LIMIT 1 ON CONFLICT(review_date) DO UPDATE SET year=EXCLUDED.year WHERE NOT EXISTS (SELECT 1 FROM events WHERE events.year=daily_reviews.year)").bind(&q.date).execute(&mut *tx).await.map_err(db_error)?;
        sqlx::query("SELECT year FROM daily_reviews WHERE review_date=$1::date AND EXISTS (SELECT 1 FROM events WHERE events.year=daily_reviews.year)").bind(&q.date).fetch_optional(&mut *tx).await.map_err(db_error)?.map(|r|r.get::<i32,_>("year"))
    };
    tx.commit().await.map_err(db_error)?;
    Ok(Json(json!({"date":q.date,"year":year})))
}
#[derive(Deserialize)] struct YearInput { year: i32 }
async fn create_year(State(app): State<App>, headers: HeaderMap, Json(input): Json<YearInput>) -> Result<StatusCode> { same_origin(&headers)?; if !(1..=9999).contains(&input.year) { return Err(bad("Year must be between 1 and 9999")); } let inserted=sqlx::query("INSERT INTO years(year) VALUES ($1) ON CONFLICT DO NOTHING").bind(input.year).execute(&app.db).await.map_err(db_error)?.rows_affected()>0; if inserted {announce(&app,"year-created",input.year,Some(input.year));} Ok(StatusCode::CREATED) }
#[derive(Deserialize)] struct YearDescription { description:String, version:i64 }
async fn year_details(State(app):State<App>,Path(year):Path<i32>)->Result<Json<Value>> {
 let row=sqlx::query("SELECT y.year,y.description,y.version,(SELECT count(*) FROM events e WHERE e.year=y.year) AS event_count FROM years y WHERE y.year=$1")
  .bind(year).fetch_optional(&app.db).await.map_err(db_error)?
  .ok_or_else(||ApiError(StatusCode::NOT_FOUND,"Year not found".into()))?;
 Ok(Json(json!({"year":row.get::<i32,_>("year"),"description":row.get::<String,_>("description"),"version":row.get::<i64,_>("version"),"event_count":row.get::<i64,_>("event_count")})))
}
async fn update_year_description(State(app):State<App>,headers:HeaderMap,Path(year):Path<i32>,Json(input):Json<YearDescription>)->Result<Json<Value>> {
 same_origin(&headers)?;
 if input.description.chars().count()>4000 {return Err(bad("Description must be at most 4000 characters"));}
 let row=sqlx::query("UPDATE years SET description=$1,version=version+1 WHERE year=$2 AND version=$3 RETURNING version")
  .bind(input.description.trim()).bind(year).bind(input.version).fetch_optional(&app.db).await.map_err(db_error)?
  .ok_or_else(||ApiError(StatusCode::CONFLICT,"This year was changed or no longer exists. Copy your text, cancel, and reopen the editor.".into()))?;
 announce(&app,"year-updated",year,Some(year));
 Ok(Json(json!({"year":year,"version":row.get::<i64,_>("version")})))
}
#[derive(Serialize, sqlx::FromRow)] struct Event { id: Uuid, year:i32, month:Option<i32>, day:Option<i32>, title:String, notes:String, version:i64, image_id:Option<Uuid> }
#[derive(Deserialize)] struct EventInput { year:i32, month:Option<i32>, day:Option<i32>, title:String, #[serde(default)] notes:String, version:Option<i64> }
fn validate_event(e:&EventInput)->Result<()> { if !(1..=9999).contains(&e.year) { return Err(bad("Invalid year")); } if e.title.trim().is_empty() || e.title.chars().count()>120 || e.notes.len()>20000 { return Err(bad("Invalid title or notes")); } if let Some(month)=e.month { if !(1..=12).contains(&month) {return Err(bad("Invalid month"));} if let Some(day)=e.day { if NaiveDate::from_ymd_opt(e.year,month as u32,day as u32).is_none(){return Err(bad("Invalid date"));} } } else if e.day.is_some() {return Err(bad("Choose a month for the day"));} Ok(()) }
const EVENT_QUERY:&str="SELECT e.id,e.year,e.month,e.day,e.title,e.notes,e.version,i.id as image_id FROM events e LEFT JOIN images i ON i.event_id=e.id";
#[derive(Serialize,Deserialize)] struct EventCursor {month:i32, day:i32, title:String, id:Uuid}
async fn event_list(State(app):State<App>, Query(q):Query<HashMap<String,String>>) -> Result<Json<Value>> {
 let year:i32=q.get("year").ok_or_else(||bad("year is required"))?.parse().map_err(|_|bad("Invalid year"))?;
 let cursor:Option<EventCursor>=q.get("after").map(|v|serde_json::from_str(v).map_err(|_|bad("Invalid event cursor"))).transpose()?;
 let mut rows=if let Some(c)=cursor {
  sqlx::query_as::<_,Event>(&format!("{EVENT_QUERY} WHERE e.year=$1 AND (COALESCE(e.month,13),COALESCE(e.day,32),e.title COLLATE \"C\",e.id)>($2,$3,$4::text COLLATE \"C\",$5) ORDER BY COALESCE(e.month,13),COALESCE(e.day,32),e.title COLLATE \"C\",e.id LIMIT 51")).bind(year).bind(c.month).bind(c.day).bind(c.title).bind(c.id).fetch_all(&app.db).await
 }else{
  sqlx::query_as::<_,Event>(&format!("{EVENT_QUERY} WHERE e.year=$1 ORDER BY COALESCE(e.month,13),COALESCE(e.day,32),e.title COLLATE \"C\",e.id LIMIT 51")).bind(year).fetch_all(&app.db).await
 }.map_err(db_error)?;
 let more=rows.len()>50;if more{rows.pop();}
 let next=if more{rows.last().map(|e|EventCursor{month:e.month.unwrap_or(13),day:e.day.unwrap_or(32),title:e.title.clone(),id:e.id})}else{None};
 Ok(Json(json!({"events":rows,"next_cursor":next})))
}
async fn get_event(State(app):State<App>, Path(id):Path<Uuid>) -> Result<Json<Event>> { let row=sqlx::query_as::<_,Event>(&format!("{EVENT_QUERY} WHERE e.id=$1")).bind(id).fetch_optional(&app.db).await.map_err(db_error)?.ok_or_else(||ApiError(StatusCode::NOT_FOUND,"Event not found".into()))?; Ok(Json(row)) }
async fn create_event(State(app):State<App>, headers:HeaderMap, Json(e):Json<EventInput>) -> Result<Json<Value>> { same_origin(&headers)?; validate_event(&e)?; let id=Uuid::new_v4(); let mut tx=app.db.begin().await.map_err(db_error)?; let new_year=sqlx::query("INSERT INTO years(year) VALUES ($1) ON CONFLICT DO NOTHING").bind(e.year).execute(&mut *tx).await.map_err(db_error)?.rows_affected()>0; sqlx::query("INSERT INTO events(id,year,month,day,title,notes) VALUES ($1,$2,$3,$4,$5,$6)").bind(id).bind(e.year).bind(e.month).bind(e.day).bind(e.title.trim()).bind(&e.notes).execute(&mut *tx).await.map_err(db_error)?; tx.commit().await.map_err(db_error)?; if new_year {announce(&app,"year-created",e.year,Some(e.year));} announce(&app,"event-created",id,Some(e.year)); Ok(Json(json!({"id":id,"version":1}))) }
async fn update_event(State(app):State<App>, headers:HeaderMap, Path(id):Path<Uuid>, Json(e):Json<EventInput>) -> Result<Json<Value>> { same_origin(&headers)?; validate_event(&e)?; let version=e.version.ok_or_else(||bad("version is required"))?; let mut tx=app.db.begin().await.map_err(db_error)?; let new_year=sqlx::query("INSERT INTO years(year) VALUES ($1) ON CONFLICT DO NOTHING").bind(e.year).execute(&mut *tx).await.map_err(db_error)?.rows_affected()>0; let row=sqlx::query("UPDATE events SET year=$1,month=$2,day=$3,title=$4,notes=$5,version=version+1 WHERE id=$6 AND version=$7 RETURNING version").bind(e.year).bind(e.month).bind(e.day).bind(e.title.trim()).bind(&e.notes).bind(id).bind(version).fetch_optional(&mut *tx).await.map_err(db_error)?; let version:i64=row.ok_or_else(||ApiError(StatusCode::CONFLICT,"Event was changed or deleted. Reopen it and try again.".into()))?.get("version"); tx.commit().await.map_err(db_error)?; if new_year {announce(&app,"year-created",e.year,Some(e.year));} announce(&app,"event-updated",id,None); Ok(Json(json!({"id":id,"version":version}))) }
#[derive(Deserialize)] struct Version { version:i64 }
async fn delete_event(State(app):State<App>,headers:HeaderMap,Path(id):Path<Uuid>,Query(v):Query<Version>)->Result<StatusCode>{ same_origin(&headers)?; let mut tx=app.db.begin().await.map_err(db_error)?; let row=sqlx::query("SELECT e.year,i.filename FROM events e LEFT JOIN images i ON i.event_id=e.id WHERE e.id=$1 AND e.version=$2 FOR UPDATE OF e").bind(id).bind(v.version).fetch_optional(&mut *tx).await.map_err(db_error)?.ok_or_else(||ApiError(StatusCode::CONFLICT,"Event was changed or deleted. Refresh and try again.".into()))?; let year:i32=row.get("year"); let filename:Option<String>=row.get("filename"); sqlx::query("DELETE FROM events WHERE id=$1").bind(id).execute(&mut *tx).await.map_err(db_error)?; tx.commit().await.map_err(db_error)?; if let Some(f)=filename {let _=fs::remove_file(app.images.join(f)).await;} announce(&app,"event-deleted",id,Some(year)); Ok(StatusCode::NO_CONTENT) }
#[derive(Serialize,sqlx::FromRow)] struct Link { id:Uuid, from_year:i32,to_year:i32,note:String,version:i64 }
#[derive(Deserialize)] struct LinkInput { from_year:i32,to_year:i32,#[serde(default)] note:String,version:Option<i64> }
async fn graph(State(app):State<App>, Query(q):Query<HashMap<String,String>>)->Result<Json<Value>> {
 let year:i32=q.get("year").ok_or_else(||bad("year is required"))?.parse().map_err(|_|bad("Invalid year"))?;
 let after:Option<Uuid>=q.get("after").map(|s|Uuid::parse_str(s).map_err(|_|bad("Invalid connection cursor"))).transpose()?;
 let mut links=sqlx::query_as::<_,Link>("SELECT id,from_year,to_year,note,version FROM connections WHERE (from_year=$1 OR to_year=$1) AND ($2::uuid IS NULL OR id>$2) ORDER BY id LIMIT 51").bind(year).bind(after).fetch_all(&app.db).await.map_err(db_error)?;
 let more=links.len()>50;if more{links.pop();}let next=if more{links.last().map(|l|l.id)}else{None};
 Ok(Json(json!({"year":year,"connections":links,"next_cursor":next})))
}
async fn create_link(State(app):State<App>,headers:HeaderMap,Json(l):Json<LinkInput>)->Result<Json<Value>>{ same_origin(&headers)?; if l.from_year==l.to_year||l.note.len()>20000{return Err(bad("Choose different years and a shorter note"));} let id=Uuid::new_v4(); sqlx::query("INSERT INTO connections(id,from_year,to_year,note) VALUES ($1,$2,$3,$4)").bind(id).bind(l.from_year).bind(l.to_year).bind(l.note).execute(&app.db).await.map_err(db_error)?; announce(&app,"connection-created",id,None);Ok(Json(json!({"id":id,"version":1}))) }
async fn update_link(State(app):State<App>,headers:HeaderMap,Path(id):Path<Uuid>,Json(l):Json<LinkInput>)->Result<Json<Value>>{same_origin(&headers)?; if l.from_year==l.to_year||l.note.len()>20000{return Err(bad("Choose different years and a shorter note"));} let version=l.version.ok_or_else(||bad("version is required"))?;let row=sqlx::query("UPDATE connections SET from_year=$1,to_year=$2,note=$3,version=version+1 WHERE id=$4 AND version=$5 RETURNING version").bind(l.from_year).bind(l.to_year).bind(l.note).bind(id).bind(version).fetch_optional(&app.db).await.map_err(db_error)?.ok_or_else(||ApiError(StatusCode::CONFLICT,"Connection was changed or deleted. Reopen it and try again.".into()))?;announce(&app,"connection-updated",id,None);Ok(Json(json!({"id":id,"version":row.get::<i64,_>("version")}))) }
async fn delete_link(State(app):State<App>,headers:HeaderMap,Path(id):Path<Uuid>,Query(v):Query<Version>)->Result<StatusCode>{same_origin(&headers)?;let result=sqlx::query("DELETE FROM connections WHERE id=$1 AND version=$2").bind(id).bind(v.version).execute(&app.db).await.map_err(db_error)?;if result.rows_affected()==0{return Err(ApiError(StatusCode::CONFLICT,"Connection was changed or deleted".into()));}announce(&app,"connection-deleted",id,None);Ok(StatusCode::NO_CONTENT)}
async fn upload_image(State(app):State<App>,headers:HeaderMap,Path(id):Path<Uuid>,Query(v):Query<Version>,mut multipart:Multipart)->Result<Json<Value>> { same_origin(&headers)?; let field=multipart.next_field().await.map_err(|_|bad("Invalid upload"))?.ok_or_else(||bad("Image required"))?; let data=field.bytes().await.map_err(|_|bad("Image too large or invalid"))?; if data.is_empty() || data.len()>10*1024*1024 {return Err(bad("Image must be at most 10 MiB"));} let content_type=if data.starts_with(&[0xff,0xd8,0xff]){"image/jpeg"}else if data.starts_with(b"\x89PNG\r\n\x1a\n"){"image/png"}else if data.starts_with(b"GIF87a")||data.starts_with(b"GIF89a"){"image/gif"}else if data.len()>12&&&data[..4]==b"RIFF"&&&data[8..12]==b"WEBP"{"image/webp"}else{return Err(bad("Choose a JPEG, PNG, GIF or WebP image"));}; let image_id=Uuid::new_v4();let filename=image_id.to_string();fs::write(app.images.join(&filename),&data).await.map_err(internal)?; let result:Result<(i64,Option<String>)>=async {let mut tx=app.db.begin().await.map_err(db_error)?;let row=sqlx::query("UPDATE events SET version=version+1 WHERE id=$1 AND version=$2 RETURNING version").bind(id).bind(v.version).fetch_optional(&mut *tx).await.map_err(db_error)?.ok_or_else(||ApiError(StatusCode::CONFLICT,"Event was changed or deleted. Reopen it and try again.".into()))?;let old=sqlx::query("DELETE FROM images WHERE event_id=$1 RETURNING filename").bind(id).fetch_optional(&mut *tx).await.map_err(db_error)?.map(|r|r.get::<String,_>("filename"));sqlx::query("INSERT INTO images(id,event_id,filename,content_type,size_bytes) VALUES($1,$2,$3,$4,$5)").bind(image_id).bind(id).bind(&filename).bind(content_type).bind(data.len() as i64).execute(&mut *tx).await.map_err(db_error)?;tx.commit().await.map_err(db_error)?;Ok((row.get("version"),old))}.await; match result { Ok((version,old))=>{if let Some(old)=old{let _=fs::remove_file(app.images.join(old)).await;} announce(&app,"event-updated",id,None);Ok(Json(json!({"image_id":image_id,"version":version})))},Err(e)=>{let _=fs::remove_file(app.images.join(filename)).await;Err(e)} } }
async fn delete_image(State(app):State<App>,headers:HeaderMap,Path(id):Path<Uuid>,Query(v):Query<Version>)->Result<Json<Value>>{same_origin(&headers)?;let mut tx=app.db.begin().await.map_err(db_error)?;let row=sqlx::query("UPDATE events SET version=version+1 WHERE id=$1 AND version=$2 RETURNING version").bind(id).bind(v.version).fetch_optional(&mut *tx).await.map_err(db_error)?.ok_or_else(||ApiError(StatusCode::CONFLICT,"Event was changed or deleted. Refresh and try again.".into()))?;let old=sqlx::query("DELETE FROM images WHERE event_id=$1 RETURNING filename").bind(id).fetch_optional(&mut *tx).await.map_err(db_error)?.map(|r|r.get::<String,_>("filename"));tx.commit().await.map_err(db_error)?;if let Some(old)=old{let _=fs::remove_file(app.images.join(old)).await;}announce(&app,"event-updated",id,None);Ok(Json(json!({"version":row.get::<i64,_>("version")})))}
async fn image(State(app):State<App>,Path(id):Path<Uuid>)->Result<Response>{let row=sqlx::query("SELECT filename,content_type FROM images WHERE id=$1").bind(id).fetch_optional(&app.db).await.map_err(db_error)?.ok_or_else(||ApiError(StatusCode::NOT_FOUND,"Image not found".into()))?;let filename:String=row.get("filename");let data=fs::read(app.images.join(filename)).await.map_err(internal)?;let kind:String=row.get("content_type");Ok(([(header::CONTENT_TYPE,kind),(header::CACHE_CONTROL,"private, max-age=31536000, immutable".into())],data).into_response())}
#[tokio::main] async fn main()->std::result::Result<(),Box<dyn std::error::Error>>{let url=env::var("DATABASE_URL").expect("Set DATABASE_URL to a PostgreSQL connection string");let db=PgPoolOptions::new().max_connections(10).connect(&url).await?;sqlx::migrate!().run(&db).await?;let images=PathBuf::from(env::var("CHRONICLE_IMAGES").unwrap_or_else(|_|"data/images".into()));fs::create_dir_all(&images).await?;let (updates,_)=broadcast::channel(128);let app=App{db,updates,images:Arc::new(images)};let router=Router::new().route("/api/daily-review",post(daily_review)).route("/api/stats",get(stats)).route("/api/years",get(years).post(create_year)).route("/api/years/:year",get(year_details).patch(update_year_description)).route("/api/events",get(event_list).post(create_event)).route("/api/events/:id",get(get_event).patch(update_event).delete(delete_event)).route("/api/events/:id/image",post(upload_image).delete(delete_image)).route("/api/images/:id",get(image)).route("/api/graph",get(graph)).route("/api/connections",post(create_link)).route("/api/connections/:id",patch(update_link).delete(delete_link)).route("/api/updates",get(socket)).layer(DefaultBodyLimit::max(11*1024*1024)).nest_service("/vendor",ServeDir::new("vendor")).route_service("/",tower_http::services::ServeFile::new("index.html")).route_service("/app.js",tower_http::services::ServeFile::new("app.js")).route_service("/style.css",tower_http::services::ServeFile::new("style.css")).with_state(app);let port=env::var("PORT").unwrap_or_else(|_|"8000".into()).parse()?;let address=SocketAddr::from(([127,0,0,1],port));let listener=tokio::net::TcpListener::bind(address).await?;println!("Chronicle running at http://{address}");axum::serve(listener,router).await?;Ok(())}
