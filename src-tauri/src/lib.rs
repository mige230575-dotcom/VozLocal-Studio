mod audio_pipeline;
mod db;
mod mcp_server;

use base64::{engine::general_purpose, Engine as _};
use db::{GenerationRecord, VoiceProfile};
use mcp_server::{start_local_mcp_server, McpAppState};
use serde_json::{json, Value};
use sqlx::SqlitePool;
use std::path::PathBuf;
use std::process::{Child, Command};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use tauri::{Manager, State};
use uuid::Uuid;

pub struct WorkerProcess(pub Mutex<Option<Child>>);

pub struct AppState {
    pub pool: SqlitePool,
    pub data_dir: PathBuf,
    pub worker_url: String,
    pub mcp_enabled: Arc<AtomicBool>,
}

fn resolve_data_dir() -> PathBuf {
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let dir = PathBuf::from(local_app_data).join("VozLocalStudio");
        let _ = std::fs::create_dir_all(dir.join("voices"));
        let _ = std::fs::create_dir_all(dir.join("outputs"));
        let _ = std::fs::create_dir_all(dir.join("temp"));
        return dir;
    }
    let fallback = PathBuf::from("vozlocal_data");
    let _ = std::fs::create_dir_all(fallback.join("voices"));
    let _ = std::fs::create_dir_all(fallback.join("outputs"));
    let _ = std::fs::create_dir_all(fallback.join("temp"));
    fallback
}

#[tauri::command]
fn save_recorded_wav(state: State<'_, AppState>, base64_wav: String) -> Result<String, String> {
    let clean_b64 = base64_wav
        .split(',')
        .last()
        .unwrap_or(&base64_wav);
    let bytes = general_purpose::STANDARD
        .decode(clean_b64)
        .map_err(|e| format!("Error decodificando audio grabado: {}", e))?;
    let temp_wav = state
        .data_dir
        .join("temp")
        .join(format!("rec_{}.wav", Uuid::new_v4()));
    std::fs::write(&temp_wav, bytes)
        .map_err(|e| format!("Error guardando grabación temporal: {}", e))?;
    Ok(temp_wav.to_string_lossy().to_string())
}

#[tauri::command]
async fn list_voice_profiles(state: State<'_, AppState>) -> Result<Vec<VoiceProfile>, String> {
    sqlx::query_as::<_, VoiceProfile>("SELECT * FROM voice_profiles ORDER BY created_at DESC")
        .fetch_all(&state.pool)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn create_voice_profile(
    state: State<'_, AppState>,
    name: String,
    description: String,
    source_audio_path: String,
    reference_transcript: String,
) -> Result<VoiceProfile, String> {
    let id = Uuid::new_v4().to_string();
    let dest_wav = state.data_dir.join("voices").join(format!("{}.wav", id));

    let duration_sec = audio_pipeline::acondicionar_muestra_vocal(
        PathBuf::from(&source_audio_path).as_path(),
        dest_wav.as_path(),
    )?;

    let created_at = chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string();
    let wav_str = dest_wav.to_string_lossy().to_string();

    sqlx::query(
        "INSERT INTO voice_profiles (id, name, description, reference_wav_path, reference_transcript, embedding_path, sample_duration_sec, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .bind(&id)
    .bind(&name)
    .bind(&description)
    .bind(&wav_str)
    .bind(&reference_transcript)
    .bind("")
    .bind(duration_sec)
    .bind(&created_at)
    .execute(&state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(VoiceProfile {
        id,
        name,
        description,
        reference_wav_path: wav_str,
        reference_transcript,
        embedding_path: String::new(),
        sample_duration_sec: duration_sec,
        created_at,
    })
}

#[tauri::command]
async fn delete_voice_profile(state: State<'_, AppState>, id: String) -> Result<(), String> {
    if let Ok(profile) = sqlx::query_as::<_, VoiceProfile>("SELECT * FROM voice_profiles WHERE id = ?")
        .bind(&id)
        .fetch_one(&state.pool)
        .await
    {
        let _ = std::fs::remove_file(profile.reference_wav_path);
    }

    sqlx::query("DELETE FROM voice_profiles WHERE id = ?")
        .bind(&id)
        .execute(&state.pool)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
async fn synthesize_tts(
    state: State<'_, AppState>,
    voice_id: String,
    text: String,
    speed: f64,
    temperature: f64,
    pause_ms: i32,
) -> Result<GenerationRecord, String> {
    let profile = sqlx::query_as::<_, VoiceProfile>("SELECT * FROM voice_profiles WHERE id = ?")
        .bind(&voice_id)
        .fetch_one(&state.pool)
        .await
        .map_err(|_| "Perfil vocal no encontrado".to_string())?;

    let gen_id = Uuid::new_v4().to_string();
    let out_wav = state.data_dir.join("outputs").join(format!("{}.wav", gen_id));
    let out_wav_str = out_wav.to_string_lossy().to_string();

    let resp = reqwest::Client::new()
        .post(format!("{}/tts/synthesize", state.worker_url))
        .json(&json!({
            "text": text,
            "ref_wav_path": profile.reference_wav_path,
            "embedding_path": profile.embedding_path,
            "output_wav_path": out_wav_str,
            "speed": speed,
            "temperature": temperature,
            "pause_ms": pause_ms
        }))
        .send()
        .await
        .map_err(|e| format!("Error conectando con motor Python: {}", e))?;

    if !resp.status().is_success() {
        let err_txt = resp.text().await.unwrap_or_default();
        return Err(format!("Error del motor IA: {}", err_txt));
    }

    let data: Value = resp.json().await.map_err(|e| e.to_string())?;
    let normalized_text = data["normalized_text"].as_str().unwrap_or(&text).to_string();
    let duration_sec = data["duration_sec"].as_f64().unwrap_or(0.0);
    let created_at = chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string();

    sqlx::query(
        "INSERT INTO generations (id, voice_id, input_text, normalized_text, output_wav_path, duration_sec, speed, temperature, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .bind(&gen_id)
    .bind(&voice_id)
    .bind(&text)
    .bind(&normalized_text)
    .bind(&out_wav_str)
    .bind(duration_sec)
    .bind(speed)
    .bind(temperature)
    .bind(&created_at)
    .execute(&state.pool)
    .await
    .map_err(|e| e.to_string())?;

    Ok(GenerationRecord {
        id: gen_id,
        voice_id,
        input_text: text,
        normalized_text,
        output_wav_path: out_wav_str,
        duration_sec,
        speed,
        temperature,
        created_at,
    })
}

#[tauri::command]
async fn list_generations(state: State<'_, AppState>) -> Result<Vec<GenerationRecord>, String> {
    sqlx::query_as::<_, GenerationRecord>("SELECT * FROM generations ORDER BY created_at DESC LIMIT 50")
        .fetch_all(&state.pool)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn create_audiobook(
    state: State<'_, AppState>,
    title: String,
    source_file_path: String,
    voice_id: String,
    speed: f64,
    temperature: f64,
) -> Result<String, String> {
    let profile = sqlx::query_as::<_, VoiceProfile>("SELECT * FROM voice_profiles WHERE id = ?")
        .bind(&voice_id)
        .fetch_one(&state.pool)
        .await
        .map_err(|_| "Perfil vocal no encontrado".to_string())?;

    let raw_bytes = std::fs::read(&source_file_path)
        .map_err(|e| format!("No se pudo leer el documento: {}", e))?;
    let clean_text: String = String::from_utf8_lossy(&raw_bytes)
        .chars()
        .filter(|c| !c.is_control() || *c == '\n' || *c == ' ')
        .collect();

    if clean_text.trim().is_empty() {
        return Err("El documento está vacío o no tiene texto legible.".to_string());
    }

    let safe_title: String = title
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { '_' })
        .collect();
    let out_wav = state
        .data_dir
        .join("outputs")
        .join(format!("audiolibro_{}_{}.wav", safe_title, Uuid::new_v4()));
    let out_wav_str = out_wav.to_string_lossy().to_string();

    let resp = reqwest::Client::new()
        .post(format!("{}/tts/synthesize", state.worker_url))
        .json(&json!({
            "text": clean_text,
            "ref_wav_path": profile.reference_wav_path,
            "embedding_path": profile.embedding_path,
            "output_wav_path": out_wav_str,
            "speed": speed,
            "temperature": temperature,
            "pause_ms": 350
        }))
        .send()
        .await
        .map_err(|e| format!("Error conectando con motor IA: {}", e))?;

    if !resp.status().is_success() {
        return Err("El motor IA falló al generar el audiolibro.".to_string());
    }

    Ok(out_wav_str)
}

#[tauri::command]
async fn dub_video(
    state: State<'_, AppState>,
    video_path: String,
    voice_id: String,
) -> Result<String, String> {
    let profile = sqlx::query_as::<_, VoiceProfile>("SELECT * FROM voice_profiles WHERE id = ?")
        .bind(&voice_id)
        .fetch_one(&state.pool)
        .await
        .map_err(|_| "Perfil vocal no encontrado".to_string())?;

    let out_video = state
        .data_dir
        .join("outputs")
        .join(format!("doblado_{}.mp4", Uuid::new_v4()));
    let out_video_str = out_video.to_string_lossy().to_string();

    let resp = reqwest::Client::new()
        .post(format!("{}/dub", state.worker_url))
        .json(&json!({
            "video_path": video_path,
            "reference_wav": profile.reference_wav_path,
            "output_video_path": out_video_str,
            "temp_dir": state.data_dir.join("temp").to_string_lossy().to_string()
        }))
        .send()
        .await
        .map_err(|e| format!("Error conectando con worker de doblaje: {}", e))?;

    if !resp.status().is_success() {
        let err = resp.text().await.unwrap_or_default();
        return Err(format!("Error en doblaje: {}", err));
    }

    Ok(out_video_str)
}

#[tauri::command]
fn toggle_mcp_server(state: State<'_, AppState>, enabled: bool) -> Result<bool, String> {
    state.mcp_enabled.store(enabled, Ordering::Relaxed);
    Ok(enabled)
}

fn spawn_python_worker() -> Option<Child> {
    let candidates = [
        ("python_worker/.venv/Scripts/python.exe", "python_worker/worker.py"),
        ("../python_worker/.venv/Scripts/python.exe", "../python_worker/worker.py"),
        ("python", "python_worker/worker.py"),
    ];

    for (py_bin, script_path) in candidates {
        if std::path::Path::new(script_path).exists() {
            if let Ok(child) = Command::new(py_bin).arg(script_path).spawn() {
                return Some(child);
            }
        }
    }
    None
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let data_dir = resolve_data_dir();
    let db_path = data_dir.join("vozlocal.sqlite");
    let pool = tauri::async_runtime::block_on(db::init_db(&db_path))
        .expect("Error inicializando SQLite");

    let mcp_enabled = Arc::new(AtomicBool::new(true));
    let worker_url = "http://127.0.0.1:8766".to_string();

    let mcp_state = McpAppState {
        pool: pool.clone(),
        worker_url: worker_url.clone(),
        outputs_dir: data_dir.join("outputs"),
        enabled: mcp_enabled.clone(),
    };

    let worker_child = spawn_python_worker();

    tauri::Builder::default()
        .manage(WorkerProcess(Mutex::new(worker_child)))
        .manage(AppState {
            pool,
            data_dir,
            worker_url,
            mcp_enabled,
        })
        .setup(move |_app| {
            tauri::async_runtime::spawn(async move {
                start_local_mcp_server(mcp_state, 8765).await;
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            save_recorded_wav,
            list_voice_profiles,
            create_voice_profile,
            delete_voice_profile,
            synthesize_tts,
            list_generations,
            create_audiobook,
            dub_video,
            toggle_mcp_server
        ])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                if let Some(state) = window.try_state::<WorkerProcess>() {
                    if let Ok(mut guard) = state.0.lock() {
                        if let Some(mut child) = guard.take() {
                            let _ = child.kill();
                            let _ = child.wait();
                        }
                    }
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("Error ejecutando VozLocal Studio");
}