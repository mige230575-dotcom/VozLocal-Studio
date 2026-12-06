import React, { useEffect, useRef, useState } from "react";
import { Mic, Square } from "lucide-react";

interface MicRecorderProps {
  onRecordedWav: (base64Wav: string, durationSec: number) => void;
}

function encodeWavMono16Bit(samples: Float32Array, sampleRate: number): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, samples.length * 2, true);
  let offset = 44;
  for (let i = 0; i < samples.length; i++, offset += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buffer], { type: "audio/wav" });
}

export const MicRecorder: React.FC<MicRecorderProps> = ({ onRecordedWav }) => {
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [level, setLevel] = useState(0);
  const [micError, setMicError] = useState<string>("");
  const [savedNotice, setSavedNotice] = useState<string>("");

  const audioCtxRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Float32Array[]>([]);
  const timerRef = useRef<number | null>(null);

  const stopRecording = async () => {
    if (timerRef.current) window.clearInterval(timerRef.current);
    setRecording(false);
    setLevel(0);
    const ctx = audioCtxRef.current;
    const sampleRate = ctx?.sampleRate || 44100;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    await ctx?.close();

    const totalLen = chunksRef.current.reduce((acc, c) => acc + c.length, 0);
    const merged = new Float32Array(totalLen);
    let pos = 0;
    for (const c of chunksRef.current) {
      merged.set(c, pos);
      pos += c.length;
    }
    const durSec = Math.round(totalLen / sampleRate);
    const wavBlob = encodeWavMono16Bit(merged, sampleRate);
    const reader = new FileReader();
    reader.onloadend = () => {
      const base64 = (reader.result as string).split(",")[1];
      onRecordedWav(base64, durSec);
      setSavedNotice(`Audio capturado (${durSec}s). Ahora presiona "Guardar Perfil Vocal Clonado".`);
    };
    reader.readAsDataURL(wavBlob);
  };

  const startRecording = async () => {
    setMicError("");
    setSavedNotice("");
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error("WebView2 no expone acceso a dispositivos de audio.");
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const ctx = new AudioContext();
      await ctx.resume();
      audioCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const processor = ctx.createScriptProcessor(4096, 1, 1);
      chunksRef.current = [];

      processor.onaudioprocess = (e) => {
        const input = e.inputBuffer.getChannelData(0);
        chunksRef.current.push(new Float32Array(input));
        let sum = 0;
        for (let i = 0; i < input.length; i++) sum += input[i] * input[i];
        setLevel(Math.min(100, Math.round(Math.sqrt(sum / input.length) * 420)));
      };

      source.connect(processor);
      processor.connect(ctx.destination);
      setSeconds(0);
      setRecording(true);
      timerRef.current = window.setInterval(() => {
        setSeconds((prev) => {
          if (prev + 1 >= 30) {
            stopRecording();
            return 30;
          }
          return prev + 1;
        });
      }, 1000);
    } catch (err: any) {
      const msg = err?.name === "NotAllowedError"
        ? "Permiso denegado: activa el acceso al micrófono para aplicaciones de escritorio en Windows."
        : err?.name === "NotFoundError"
        ? "No se detectó ningún micrófono conectado o activo en Windows."
        : `Error de micrófono: ${err?.message || String(err)}`;
      setMicError(msg);
    }
  };

  useEffect(
    () => () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
    },
    []
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
      <div style={{ display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
        {!recording ? (
          <button type="button" className="btn-neon-magenta" onClick={startRecording}>
            <Mic size={18} /> Grabar Muestra (6 - 30s)
          </button>
        ) : (
          <button type="button" className="btn-neon-cyan" onClick={stopRecording}>
            <Square size={18} /> Detener ({seconds}s / 30s)
          </button>
        )}
        <span style={{ fontSize: "0.84rem", color: seconds >= 6 ? "#39ff14" : "#8b9bb4" }}>
          {recording ? `Grabando... (${seconds}s)` : "Listo para capturar desde micrófono"}
        </span>
      </div>
      <div
        style={{
          height: "12px",
          background: "#05070c",
          borderRadius: "999px",
          overflow: "hidden",
          border: "1px solid rgba(0,245,212,0.3)",
        }}
      >
        <div
          style={{
            width: `${level}%`,
            height: "100%",
            background: "linear-gradient(90deg, #00f5d4, #9b5de5, #ff007f)",
            transition: "width 0.08s linear",
          }}
        />
      </div>
      {micError && (
        <div style={{ color: "#ff007f", fontSize: "0.83rem", fontWeight: 600 }}>
          {micError}
        </div>
      )}
      {savedNotice && (
        <div style={{ color: "#39ff14", fontSize: "0.83rem", fontWeight: 600 }}>
          {savedNotice}
        </div>
      )}
    </div>
  );
};