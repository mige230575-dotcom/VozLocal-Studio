import React, { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Download, Pause, Play, Repeat } from "lucide-react";

interface WaveformPlayerProps {
  wavFilePath: string;
  title?: string;
}

export const WaveformPlayer: React.FC<WaveformPlayerProps> = ({ wavFilePath, title }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [audioUrl, setAudioUrl] = useState<string>("");
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(false);
  const [peaks, setPeaks] = useState<number[]>([]);
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    if (!wavFilePath) return;
    let revokedUrl = "";
    (async () => {
      const payload = await invoke<{ base64_audio: string; mime_type: string }>(
        "read_audio_file_base64",
        { filePath: wavFilePath, asMp3: false }
      );
      const bin = atob(payload.base64_audio);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      revokedUrl = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
      setAudioUrl(revokedUrl);

      const ctx = new AudioContext();
      const decoded = await ctx.decodeAudioData(bytes.buffer.slice(0));
      const ch = decoded.getChannelData(0);
      const bars = 95;
      const step = Math.max(1, Math.floor(ch.length / bars));
      const arr: number[] = [];
      for (let i = 0; i < bars; i++) {
        let max = 0;
        for (let j = 0; j < step; j++) {
          const v = Math.abs(ch[i * step + j] || 0);
          if (v > max) max = v;
        }
        arr.push(Math.max(0.08, Math.min(1, max * 1.4)));
      }
      setPeaks(arr);
      await ctx.close();
    })();
    return () => {
      if (revokedUrl) URL.revokeObjectURL(revokedUrl);
    };
  }, [wavFilePath]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || peaks.length === 0) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const w = canvas.width,
      h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    const barW = w / peaks.length;
    peaks.forEach((p, idx) => {
      const ratio = idx / peaks.length;
      const barH = p * (h * 0.82);
      ctx.fillStyle = ratio <= progress ? "#00f5d4" : "#3a2459";
      ctx.shadowColor = ratio <= progress ? "#00f5d4" : "transparent";
      ctx.shadowBlur = ratio <= progress ? 10 : 0;
      ctx.fillRect(idx * barW + 1, (h - barH) / 2, Math.max(2, barW - 2), barH);
    });
  }, [peaks, progress]);

  const descargarFormato = async (asMp3: boolean) => {
    const payload = await invoke<{ base64_audio: string; mime_type: string }>(
      "read_audio_file_base64",
      { filePath: wavFilePath, asMp3 }
    );
    const link = document.createElement("a");
    link.href = `data:${payload.mime_type};base64,${payload.base64_audio}`;
    link.download = `VozLocal_${Date.now()}.${asMp3 ? "mp3" : "wav"}`;
    link.click();
  };

  if (!wavFilePath) return null;

  return (
    <div className="waveform-box">
      <div style={{ marginBottom: "8px", color: "#00f5d4", fontWeight: 700, fontSize: "0.88rem" }}>
        {title || "Onda Acústica Generada (24 kHz / 16-bit PCM)"}
      </div>
      <canvas
        ref={canvasRef}
        width={760}
        height={84}
        style={{ width: "100%", height: "84px", cursor: "pointer", borderRadius: "8px" }}
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const pct = (e.clientX - rect.left) / rect.width;
          if (audioRef.current && audioRef.current.duration) {
            audioRef.current.currentTime = pct * audioRef.current.duration;
            setProgress(pct);
          }
        }}
      />
      {audioUrl && (
        <audio
          ref={audioRef}
          src={audioUrl}
          loop={loop}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => {
            setPlaying(false);
            setProgress(0);
          }}
          onTimeUpdate={(e) => {
            if (e.currentTarget.duration)
              setProgress(e.currentTarget.currentTime / e.currentTarget.duration);
          }}
        />
      )}
      <div style={{ display: "flex", gap: "10px", marginTop: "10px", flexWrap: "wrap" }}>
        <button
          type="button"
          className="btn-neon-cyan"
          onClick={() => (playing ? audioRef.current?.pause() : audioRef.current?.play())}
        >
          {playing ? <Pause size={16} /> : <Play size={16} />} {playing ? "Pausar" : "Reproducir"}
        </button>
        <button
          type="button"
          className="btn-outline"
          style={{ borderColor: loop ? "#ff007f" : "#00f5d4", color: loop ? "#ff007f" : "#00f5d4" }}
          onClick={() => setLoop(!loop)}
        >
          <Repeat size={16} /> Bucle: {loop ? "ON" : "OFF"}
        </button>
        <button type="button" className="btn-outline" onClick={() => descargarFormato(false)}>
          <Download size={16} /> WAV Sin Pérdida
        </button>
        <button type="button" className="btn-outline" onClick={() => descargarFormato(true)}>
          <Download size={16} /> MP3 (320 kbps)
        </button>
      </div>
    </div>
  );
};