use serde::{Deserialize, Serialize};
use sqlx::{sqlite::SqlitePoolOptions, FromRow, SqlitePool};
use std::path::Path;

#[derive(Debug, Serialize, Deserialize, FromRow, Clone)]
pub struct VoiceProfile {
    pub id: String,
    pub name: String,
    pub description: String,
    pub reference_wav_path: String,
    pub reference_transcript: String,
    pub embedding_path: String,
    pub sample_duration_sec: f64,
    pub created_at: String,
}

#[derive(Debug, Serialize, Deserialize, FromRow, Clone)]
pub struct GenerationRecord {
    pub id: String,
    pub voice_id: String,
    pub input_text: String,
    pub normalized_text: String,
    pub output_wav_path: String,
    pub duration_sec: f64,
    pub speed: f64,
    pub temperature: f64,
    pub created_at: String,
}

#[derive(Debug, Serialize, Deserialize, FromRow, Clone)]
pub struct AudiobookProject {
    pub id: String,
    pub title: String,
    pub source_file_path: String,
    pub voice_id: String,
    pub total_chunks: i64,
    pub completed_chunks: i64,
    pub output_file_path: String,
    pub status: String,
    pub created_at: String,
}

pub async fn init_db(db_path: &Path) -> Result<SqlitePool, sqlx::Error> {
    let url = format!("sqlite:{}?mode=rwc", db_path.to_string_lossy());
    let pool = SqlitePoolOptions::new()
        .max_connections(5)
        .connect(&url)
        .await?;

    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS voice_profiles (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            description TEXT NOT NULL,
            reference_wav_path TEXT NOT NULL,
            reference_transcript TEXT NOT NULL,
            embedding_path TEXT NOT NULL,
            sample_duration_sec REAL NOT NULL,
            created_at DATETIME NOT NULL
        );
        CREATE TABLE IF NOT EXISTS generations (
            id TEXT PRIMARY KEY,
            voice_id TEXT NOT NULL,
            input_text TEXT NOT NULL,
            normalized_text TEXT NOT NULL,
            output_wav_path TEXT NOT NULL,
            duration_sec REAL NOT NULL,
            speed REAL NOT NULL,
            temperature REAL NOT NULL,
            created_at DATETIME NOT NULL
        );
        CREATE TABLE IF NOT EXISTS audiobook_projects (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            source_file_path TEXT NOT NULL,
            voice_id TEXT NOT NULL,
            total_chunks INTEGER NOT NULL,
            completed_chunks INTEGER NOT NULL,
            output_file_path TEXT NOT NULL,
            status TEXT NOT NULL,
            created_at DATETIME NOT NULL
        );
        CREATE TABLE IF NOT EXISTS app_settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        "#,
    )
    .execute(&pool)
    .await?;

    sqlx::query("INSERT OR IGNORE INTO app_settings (key, value) VALUES ('mcp_port', '8765'), ('mcp_enabled', 'true')")
        .execute(&pool)
        .await?;

    Ok(pool)
}