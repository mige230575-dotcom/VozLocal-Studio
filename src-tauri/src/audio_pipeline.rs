use std::path::Path;
use std::process::Command;

pub fn acondicionar_muestra_vocal(input_path: &Path, output_wav: &Path) -> Result<f64, String> {
    let status = Command::new("ffmpeg")
        .args([
            "-y",
            "-i",
            input_path.to_str().unwrap_or_default(),
            "-af",
            "highpass=f=80,silenceremove=start_periods=1:start_duration=0.1:start_threshold=-45dB:stop_periods=-1:stop_duration=0.3:stop_threshold=-45dB,loudnorm=I=-20:TP=-1.5:LRA=11",
            "-ac",
            "1",
            "-ar",
            "24000",
            "-sample_fmt",
            "s16",
            output_wav.to_str().unwrap_or_default(),
        ])
        .status()
        .map_err(|e| format!("Error ejecutando FFmpeg: {}", e))?;

    if !status.success() {
        return Err("FFmpeg falló al acondicionar la muestra de audio.".into());
    }

    let out = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            output_wav.to_str().unwrap_or_default(),
        ])
        .output()
        .map_err(|e| format!("Error ejecutando ffprobe: {}", e))?;

    let dur: f64 = String::from_utf8_lossy(&out.stdout)
        .trim()
        .parse()
        .unwrap_or(10.0);
    Ok((dur * 100.0).round() / 100.0)
}

pub fn exportar_mp3_320(wav_path: &Path, mp3_path: &Path) -> Result<(), String> {
    let status = Command::new("ffmpeg")
        .args([
            "-y",
            "-i",
            wav_path.to_str().unwrap_or_default(),
            "-codec:a",
            "libmp3lame",
            "-b:a",
            "320k",
            mp3_path.to_str().unwrap_or_default(),
        ])
        .status()
        .map_err(|e| format!("Error convirtiendo a MP3: {}", e))?;

    if !status.success() {
        return Err("Error al exportar archivo MP3 320kbps.".into());
    }
    Ok(())
}