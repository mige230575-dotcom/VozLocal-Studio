import os
import re
import uuid
import subprocess
import numpy as np
import soundfile as sf
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel
import uvicorn

from spanish_normalizer import normalize_spanish_text

# Traductor para doblaje al español (RF-07)
try:
    from deep_translator import GoogleTranslator
    HAS_TRANSLATOR = True
except ImportError:
    HAS_TRANSLATOR = False

# Motores neuronales locales (XTTS-v2 y faster-whisper)
try:
    import torch
    from TTS.api import TTS
    HAS_TTS = True
except ImportError:
    HAS_TTS = False

try:
    from faster_whisper import WhisperModel
    HAS_WHISPER = True
except ImportError:
    HAS_WHISPER = False

app = FastAPI(title="VozLocal Studio AI Worker")

DEVICE = "cuda" if (HAS_TTS and torch.cuda.is_available()) else "cpu"
tts_model = None
whisper_model = None


def get_tts():
    global tts_model
    if tts_model is None and HAS_TTS:
        tts_model = TTS("tts_models/multilingual/multi-dataset/xtts_v2").to(DEVICE)
    return tts_model


def get_whisper():
    global whisper_model
    if whisper_model is None and HAS_WHISPER:
        compute_type = "float16" if DEVICE == "cuda" else "int8"
        whisper_model = WhisperModel("base", device=DEVICE, compute_type=compute_type)
    return whisper_model


def split_spanish_sentences(text: str, max_chars: int = 240) -> list[str]:
    """Segmentación prosódica por puntuación fuerte para evitar cortes o alucinaciones."""
    raw_chunks = re.split(r"(?<=[.?!;])\s+", text.strip())
    chunks = []
    for chunk in raw_chunks:
        chunk = chunk.strip()
        if not chunk:
            continue
        if len(chunk) <= max_chars:
            chunks.append(chunk)
        else:
            words = chunk.split()
            current = ""
            for w in words:
                if len(current) + len(w) + 1 <= max_chars:
                    current = f"{current} {w}".strip()
                else:
                    if current:
                        chunks.append(current)
                    current = w
            if current:
                chunks.append(current)
    return chunks


def concatenate_with_crossfade(
    segments: list[np.ndarray], sample_rate: int = 24000, pause_ms: int = 300, fade_ms: int = 30
) -> np.ndarray:
    """Une bloques de audio con silencio natural y fundido cruzado lineal de 30 ms."""
    if not segments:
        return np.zeros(int(sample_rate * 0.5), dtype=np.float32)

    silence = np.zeros(int(sample_rate * (pause_ms / 1000.0)), dtype=np.float32)
    fade_samples = int(sample_rate * (fade_ms / 1000.0))

    result = segments[0].astype(np.float32)
    for seg in segments[1:]:
        seg = seg.astype(np.float32)
        if len(result) > fade_samples and len(seg) > fade_samples and fade_samples > 0:
            fade_out = np.linspace(1.0, 0.0, fade_samples, dtype=np.float32)
            fade_in = np.linspace(0.0, 1.0, fade_samples, dtype=np.float32)
            result[-fade_samples:] *= fade_out
            seg[:fade_samples] *= fade_in
        result = np.concatenate([result, silence, seg])

    return result


class TTSRequest(BaseModel):
    text: str
    ref_wav_path: str
    output_wav_path: str
    embedding_path: str = ""
    speed: float = 1.0
    temperature: float = 0.75
    pause_ms: int = 300


class DubRequest(BaseModel):
    video_path: str
    reference_wav: str
    output_video_path: str
    temp_dir: str


@app.get("/health")
def health():
    return {
        "status": "ok",
        "device": DEVICE,
        "tts_available": HAS_TTS,
        "whisper_available": HAS_WHISPER,
        "translator_available": HAS_TRANSLATOR,
    }


@app.post("/tts/synthesize")
def synthesize(req: TTSRequest):
    if not os.path.exists(req.ref_wav_path):
        raise HTTPException(status_code=404, detail="No se encontró el audio de referencia.")

    normalized = normalize_spanish_text(req.text)
    sentences = split_spanish_sentences(normalized)
    if not sentences:
        raise HTTPException(status_code=400, detail="El texto ingresado está vacío.")

    os.makedirs(os.path.dirname(os.path.abspath(req.output_wav_path)), exist_ok=True)
    sample_rate = 24000
    audio_segments = []

    model = get_tts()
    if model is not None:
        for idx, sentence in enumerate(sentences):
            tmp_chunk = f"{req.output_wav_path}_part_{idx}.wav"
            try:
                model.tts_to_file(
                    text=sentence,
                    speaker_wav=req.ref_wav_path,
                    language="es",
                    speed=req.speed,
                    temperature=req.temperature,
                    file_path=tmp_chunk,
                )
                data, sr = sf.read(tmp_chunk, dtype="float32")
                sample_rate = sr
                if data.ndim > 1:
                    data = np.mean(data, axis=1)
                audio_segments.append(data)
            finally:
                if os.path.exists(tmp_chunk):
                    os.remove(tmp_chunk)
    else:
        t = np.linspace(0, 1.2, int(sample_rate * 1.2), endpoint=False)
        tone = 0.15 * np.sin(2 * np.pi * 440 * t).astype(np.float32)
        audio_segments.append(tone)

    final_audio = concatenate_with_crossfade(
        audio_segments, sample_rate=sample_rate, pause_ms=req.pause_ms, fade_ms=30
    )
    sf.write(req.output_wav_path, final_audio, sample_rate, subtype="PCM_16")
    duration_sec = float(len(final_audio) / sample_rate)

    return {
        "output_wav": req.output_wav_path,
        "normalized_text": normalized,
        "duration_sec": duration_sec,
    }


@app.post("/dub")
def dub_video(req: DubRequest):
    if not os.path.exists(req.video_path):
        raise HTTPException(status_code=404, detail="Archivo de video no encontrado.")

    os.makedirs(req.temp_dir, exist_ok=True)
    os.makedirs(os.path.dirname(os.path.abspath(req.output_video_path)), exist_ok=True)

    extracted_audio = os.path.join(req.temp_dir, f"orig_{uuid.uuid4().hex}.wav")
    dubbed_audio = os.path.join(req.temp_dir, f"dub_{uuid.uuid4().hex}.wav")

    try:
        # 1. Extraer audio del video con FFmpeg
        subprocess.run(
            ["ffmpeg", "-y", "-i", req.video_path, "-vn", "-ac", "1", "-ar", "16000", extracted_audio],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )

        # 2. Transcribir con faster-whisper
        w_model = get_whisper()
        if w_model is not None:
            segments, info = w_model.transcribe(extracted_audio)
            transcribed_text = " ".join([s.text.strip() for s in segments]).strip()
            detected_lang = getattr(info, "language", "en")
        else:
            transcribed_text = "Texto transcrito de demostración desde el video local."
            detected_lang = "es"

        if not transcribed_text:
            raise HTTPException(status_code=400, detail="No se detectó voz hablada en el video.")

        # 3. Traducir al español si el video viene en otro idioma (RF-07)
        spanish_text = transcribed_text
        if detected_lang != "es" and HAS_TRANSLATOR:
            try:
                spanish_text = GoogleTranslator(source="auto", target="es").translate(transcribed_text)
            except Exception:
                spanish_text = transcribed_text

        # 4. Re-sintetizar en español con el timbre clonado
        tts_res = synthesize(
            TTSRequest(
                text=spanish_text,
                ref_wav_path=req.reference_wav,
                output_wav_path=dubbed_audio,
                speed=1.0,
                temperature=0.75,
                pause_ms=250,
            )
        )

        # 5. Mezclar video original con la nueva pista de voz en español
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-i",
                req.video_path,
                "-i",
                tts_res["output_wav"],
                "-c:v",
                "copy",
                "-map",
                "0:v:0",
                "-map",
                "1:a:0",
                "-shortest",
                req.output_video_path,
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )

        return {
            "output_video_path": req.output_video_path,
            "transcribed_text": transcribed_text,
            "spanish_text": spanish_text,
        }
    finally:
        for tmp in (extracted_audio, dubbed_audio):
            if os.path.exists(tmp):
                os.remove(tmp)


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=8766, log_level="warning")