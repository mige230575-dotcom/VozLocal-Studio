use axum::{
    extract::State,
    http::StatusCode,
    routing::{get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::SqlitePool;
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use uuid::Uuid;

use crate::db::VoiceProfile;

#[derive(Clone)]
pub struct McpAppState {
    pub pool: SqlitePool,
    pub worker_url: String,
    pub outputs_dir: PathBuf,
    pub enabled: Arc<AtomicBool>,
}

#[derive(Deserialize)]
pub struct RestTtsRequest {
    pub voice_id: String,
    pub text: String,
    pub speed: Option<f64>,
    pub temperature: Option<f64>,
}

#[derive(Serialize)]
pub struct RestTtsResponse {
    pub id: String,
    pub output_wav_path: String,
    pub normalized_text: String,
    pub duration_sec: f64,
}

pub async fn start_local_mcp_server(state: McpAppState, port: u16) {
    let app = Router::new()
        .route("/health", get(health_handler))
        .route("/api/voices", get(list_voices_handler))
        .route("/api/tts", post(rest_tts_handler))
        .route("/mcp", post(mcp_jsonrpc_handler))
        .with_state(state);

    if let Ok(listener) = tokio::net::TcpListener::bind(format!("127.0.0.1:{}", port)).await {
        let _ = axum::serve(listener, app).await;
    }
}

async fn health_handler(State(state): State<McpAppState>) -> Json<Value> {
    Json(json!({
        "service": "VozLocal Studio MCP/REST Bridge",
        "enabled": state.enabled.load(Ordering::Relaxed),
        "endpoint": "127.0.0.1:8765"
    }))
}

async fn list_voices_handler(
    State(state): State<McpAppState>,
) -> Result<Json<Vec<VoiceProfile>>, StatusCode> {
    if !state.enabled.load(Ordering::Relaxed) {
        return Err(StatusCode::SERVICE_UNAVAILABLE);
    }
    let profiles = sqlx::query_as::<_, VoiceProfile>("SELECT * FROM voice_profiles ORDER BY created_at DESC")
        .fetch_all(&state.pool)
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(Json(profiles))
}

async fn rest_tts_handler(
    State(state): State<McpAppState>,
    Json(payload): Json<RestTtsRequest>,
) -> Result<Json<RestTtsResponse>, (StatusCode, String)> {
    if !state.enabled.load(Ordering::Relaxed) {
        return Err((StatusCode::SERVICE_UNAVAILABLE, "Servidor MCP desactivado".into()));
    }
    let profile = sqlx::query_as::<_, VoiceProfile>("SELECT * FROM voice_profiles WHERE id = ?")
        .bind(&payload.voice_id)
        .fetch_one(&state.pool)
        .await
        .map_err(|_| (StatusCode::NOT_FOUND, "Perfil no encontrado".into()))?;

    let gen_id = Uuid::new_v4().to_string();
    let out_wav = state.outputs_dir.join(format!("mcp_{}.wav", gen_id));
    let worker_res = reqwest::Client::new()
        .post(format!("{}/tts/synthesize", state.worker_url))
        .json(&json!({
            "text": payload.text,
            "ref_wav_path": profile.reference_wav_path,
            "embedding_path": profile.embedding_path,
            "output_wav_path": out_wav.to_string_lossy(),
            "speed": payload.speed.unwrap_or(1.0),
            "temperature": payload.temperature.unwrap_or(0.65),
            "pause_ms": 300
        }))
        .send()
        .await
        .map_err(|e| (StatusCode::BAD_GATEWAY, e.to_string()))?;

    let data: Value = worker_res
        .json()
        .await
        .map_err(|e| (StatusCode::BAD_GATEWAY, e.to_string()))?;

    Ok(Json(RestTtsResponse {
        id: gen_id,
        output_wav_path: out_wav.to_string_lossy().to_string(),
        normalized_text: data["normalized_text"].as_str().unwrap_or("").to_string(),
        duration_sec: data["duration_sec"].as_f64().unwrap_or(0.0),
    }))
}

async fn mcp_jsonrpc_handler(State(state): State<McpAppState>, Json(req): Json<Value>) -> Json<Value> {
    let id = req.get("id").cloned().unwrap_or(json!(1));
    if !state.enabled.load(Ordering::Relaxed) {
        return Json(json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": -32000, "message": "Servidor MCP desactivado" }
        }));
    }
    match req["method"].as_str().unwrap_or("") {
        "initialize" => Json(json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "protocolVersion": "2024-11-05",
                "serverInfo": { "name": "vozlocal-studio", "version": "1.0.0" },
                "capabilities": { "tools": {} }
            }
        })),
        "tools/list" => Json(json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "tools": [{
                    "name": "sintetizar_voz_espanol",
                    "description": "Genera audio en español con perfil clonado",
                    "inputSchema": {
                        "type": "object",
                        "properties": {
                            "voice_id": { "type": "string" },
                            "text": { "type": "string" }
                        },
                        "required": ["voice_id", "text"]
                    }
                }]
            }
        })),
        "tools/call" => {
            let args = &req["params"]["arguments"];
            match rest_tts_handler(
                State(state),
                Json(RestTtsRequest {
                    voice_id: args["voice_id"].as_str().unwrap_or("").into(),
                    text: args["text"].as_str().unwrap_or("").into(),
                    speed: Some(1.0),
                    temperature: Some(0.65),
                }),
            )
            .await
            {
                Ok(Json(res)) => Json(json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "result": {
                        "content": [{
                            "type": "text",
                            "text": format!("Audio generado en: {} ({}s)", res.output_wav_path, res.duration_sec)
                        }]
                    }
                })),
                Err((_, msg)) => Json(json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": { "code": -32603, "message": msg }
                })),
            }
        }
        _ => Json(json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": -32601, "message": "Método no soportado" }
        })),
    }
}