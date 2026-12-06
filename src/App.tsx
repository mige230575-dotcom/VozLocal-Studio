import React, { useState, useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { MicRecorder } from "./components/MicRecorder";
import { WaveformPlayer } from "./components/WaveformPlayer";
import "./styles.css";

interface VoiceProfile {
  id: string;
  name: string;
  description: string;
  reference_wav_path: string;
  reference_transcript: string;
  sample_duration_sec: number;
  created_at: string;
}

interface GenerationRecord {
  id: string;
  voice_id: string;
  input_text: string;
  normalized_text: string;
  output_wav_path: string;
  duration_sec: number;
  speed: number;
  temperature: number;
  created_at: string;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<
    "tts" | "voices" | "audiobooks" | "dubbing" | "history" | "settings"
  >("tts");

  const [profiles, setProfiles] = useState<VoiceProfile[]>([]);
  const [selectedVoiceId, setSelectedVoiceId] = useState<string>("");
  const [history, setHistory] = useState<GenerationRecord[]>([]);
  const [statusMsg, setStatusMsg] = useState<string>("Motor local listo • 100% Offline");
  const [isLoading, setIsLoading] = useState<boolean>(false);

  // Estudio TTS
  const [ttsText, setTtsText] = useState<string>(
    "¡Hola! Bienvenido a VozLocal Studio. En el año 2026, el Dr. García probó esta síntesis por $50 pesos sin conexión a internet."
  );
  const [speed, setSpeed] = useState<number>(1.0);
  const [temperature, setTemperature] = useState<number>(0.75);
  const [pauseMs, setPauseMs] = useState<number>(300);
  const [currentAudioPath, setCurrentAudioPath] = useState<string>("");

  // Biblioteca de Voces y Modal Ético (SRS Sec. 8)
  const [newVoiceName, setNewVoiceName] = useState<string>("");
  const [newVoiceDesc, setNewVoiceDesc] = useState<string>("");
  const [newVoiceTranscript, setNewVoiceTranscript] = useState<string>("");
  const [importedAudioPath, setImportedAudioPath] = useState<string>("");
  const [showEthicsModal, setShowEthicsModal] = useState<boolean>(false);
  const [pendingAudioPath, setPendingAudioPath] = useState<string>("");

  // Audiolibros
  const [bookFilePath, setBookFilePath] = useState<string>("");
  const [bookTitle, setBookTitle] = useState<string>("");
  const [bookOutputPath, setBookOutputPath] = useState<string>("");

  // Doblaje de Video
  const [videoFilePath, setVideoFilePath] = useState<string>("");
  const [dubbedVideoPath, setDubbedVideoPath] = useState<string>("");

  // Configuración MCP
  const [mcpRunning, setMcpRunning] = useState<boolean>(true);
  const [computeDevice, setComputeDevice] = useState<string>("auto");

  useEffect(() => {
    loadProfiles();
    loadHistory();
  }, []);

  async function loadProfiles() {
    try {
      const list = await invoke<VoiceProfile[]>("list_voice_profiles");
      setProfiles(list);
      if (list.length > 0 && !selectedVoiceId) {
        setSelectedVoiceId(list[0].id);
      }
    } catch (err) {
      console.error("Error cargando perfiles:", err);
    }
  }

  async function loadHistory() {
    try {
      const list = await invoke<GenerationRecord[]>("list_generations");
      setHistory(list);
    } catch (err) {
      console.error("Error cargando historial:", err);
    }
  }

  async function handleRecordedWav(base64Wav: string, durationSec: number) {
    try {
      setStatusMsg(`Muestra capturada (${durationSec.toFixed(1)}s). Guardando audio temporal...`);
      const savedTempPath = await invoke<string>("save_recorded_wav", { base64Wav });
      setImportedAudioPath(savedTempPath);
      if (newVoiceName.trim()) {
        requestCreateVoiceProfile(savedTempPath);
      } else {
        setStatusMsg("Audio grabado listo. Escribe un nombre arriba y presiona Guardar Perfil Vocal.");
      }
    } catch (err) {
      setStatusMsg(`Error guardando grabación: ${err}`);
      alert(`Error guardando grabación: ${err}`);
    }
  }

  // Abre el modal ético estilizado antes de crear el perfil
  function requestCreateVoiceProfile(audioPathOverride?: string) {
    const finalPath = (audioPathOverride || importedAudioPath).trim().replace(/^"|"$/g, "");
    if (!newVoiceName.trim()) {
      alert("Por favor escribe un nombre para el perfil vocal.");
      return;
    }
    if (!finalPath) {
      alert("Primero graba una muestra (6 a 30 segundos) o indica la ruta de un archivo de audio.");
      return;
    }
    setPendingAudioPath(finalPath);
    setShowEthicsModal(true);
  }

  async function confirmAndSaveVoiceProfile() {
    setShowEthicsModal(false);
    try {
      setIsLoading(true);
      setStatusMsg("Acondicionando muestra (filtro paso alto 80Hz, normalización -20 LUFS)...");
      const created = await invoke<VoiceProfile>("create_voice_profile", {
        name: newVoiceName.trim(),
        description: newVoiceDesc.trim() || "Voz clonada en español",
        sourceAudioPath: pendingAudioPath,
        referenceTranscript: newVoiceTranscript.trim(),
      });
      setNewVoiceName("");
      setNewVoiceDesc("");
      setNewVoiceTranscript("");
      setImportedAudioPath("");
      setPendingAudioPath("");
      await loadProfiles();
      setSelectedVoiceId(created.id);
      setStatusMsg(`Perfil "${created.name}" creado con éxito.`);
    } catch (err) {
      setStatusMsg(`Error al crear perfil: ${err}`);
      alert(`Error al crear perfil: ${err}`);
    } finally {
      setIsLoading(false);
    }
  }

  async function handleDeleteProfile(id: string) {
    if (!window.confirm("¿Eliminar este perfil vocal permanentemente?")) return;
    try {
      await invoke("delete_voice_profile", { id });
      await loadProfiles();
      setStatusMsg("Perfil vocal eliminado.");
    } catch (err) {
      setStatusMsg(`Error al eliminar perfil: ${err}`);
    }
  }

  async function handleSynthesize() {
    if (!selectedVoiceId) {
      alert("Selecciona o crea primero un perfil de voz.");
      return;
    }
    if (!ttsText.trim()) {
      alert("Escribe el texto en español que deseas sintetizar.");
      return;
    }

    try {
      setIsLoading(true);
      setStatusMsg("Normalizando texto en español y sintetizando voz neuronal...");
      const res = await invoke<GenerationRecord>("synthesize_tts", {
        voiceId: selectedVoiceId,
        text: ttsText,
        speed,
        temperature,
        pauseMs,
      });
      setCurrentAudioPath(res.output_wav_path);
      await loadHistory();
      setStatusMsg(`Síntesis completada (${res.duration_sec.toFixed(1)}s).`);
    } catch (err) {
      setStatusMsg(`Error en síntesis TTS: ${err}`);
      alert(`Error en síntesis TTS: ${err}`);
    } finally {
      setIsLoading(false);
    }
  }

  async function handleGenerateAudiobook() {
    if (!selectedVoiceId) {
      alert("Selecciona una voz clonada para narrar el audiolibro.");
      return;
    }
    if (!bookFilePath.trim()) {
      alert("Indica la ruta completa del archivo TXT, MD, PDF o EPUB.");
      return;
    }

    try {
      setIsLoading(true);
      setStatusMsg("Segmentando documento por oraciones y narrando audiolibro...");
      const cleanPath = bookFilePath.trim().replace(/^"|"$/g, "");
      const outputPath = await invoke<string>("create_audiobook", {
        title: bookTitle || "Audiolibro",
        sourceFilePath: cleanPath,
        voiceId: selectedVoiceId,
        speed,
        temperature,
      });
      setBookOutputPath(outputPath);
      setStatusMsg("Audiolibro generado correctamente.");
    } catch (err) {
      setStatusMsg(`Error generando audiolibro: ${err}`);
      alert(`Error generando audiolibro: ${err}`);
    } finally {
      setIsLoading(false);
    }
  }

  async function handleDubVideo() {
    if (!selectedVoiceId) {
      alert("Selecciona el perfil de voz que se usará para doblar el video.");
      return;
    }
    if (!videoFilePath.trim()) {
      alert("Indica la ruta completa del video (.mp4 o .mkv).");
      return;
    }

    try {
      setIsLoading(true);
      setStatusMsg("Extrayendo audio con FFmpeg, transcribiendo con Whisper y doblando al español...");
      const cleanPath = videoFilePath.trim().replace(/^"|"$/g, "");
      const outVideo = await invoke<string>("dub_video", {
        videoPath: cleanPath,
        voiceId: selectedVoiceId,
      });
      setDubbedVideoPath(outVideo);
      setStatusMsg("Doblaje de video completado con éxito.");
    } catch (err) {
      setStatusMsg(`Error en doblaje de video: ${err}`);
      alert(`Error en doblaje de video: ${err}`);
    } finally {
      setIsLoading(false);
    }
  }

  async function handleToggleMcp() {
    try {
      const nextState = !mcpRunning;
      await invoke("toggle_mcp_server", { enabled: nextState });
      setMcpRunning(nextState);
      setStatusMsg(
        nextState
          ? "Servidor local MCP/REST activo en http://127.0.0.1:8765"
          : "Servidor local MCP/REST detenido."
      );
    } catch (err) {
      setStatusMsg(`Error cambiando estado MCP: ${err}`);
    }
  }

  return (
    <div className="app-shell">
      {/* Modal Ético Neón (SRS Sección 8) */}
      {showEthicsModal && (
        <div className="modal-backdrop">
          <div className="modal-box">
            <h2 style={{ color: "var(--neon-magenta)", marginBottom: "10px" }}>
              Aviso Ético y Uso Responsable
            </h2>
            <p style={{ color: "var(--text-main)", fontSize: "0.92rem", lineHeight: 1.5, marginBottom: "18px" }}>
              Al crear este perfil de voz, confirmas que cuentas con el{" "}
              <strong style={{ color: "var(--neon-cyan)" }}>consentimiento explícito del titular</strong>{" "}
              de la muestra vocal y aceptas la prohibición estricta de suplantación de identidad o uso fraudulento.
            </p>
            <div style={{ display: "flex", gap: "12px", justifyContent: "flex-end" }}>
              <button
                className="btn-outline"
                onClick={() => {
                  setShowEthicsModal(false);
                  setStatusMsg("Creación de perfil cancelada.");
                }}
              >
                Cancelar
              </button>
              <button className="btn-neon-magenta" onClick={confirmAndSaveVoiceProfile}>
                Acepto y Guardar Perfil
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Barra Lateral Neón */}
      <aside className="sidebar">
        <div>
          <div className="brand-box">
            <div className="brand-logo">VL</div>
            <div>
              <div className="brand-title">VozLocal Studio</div>
              <div className="brand-sub">Neural TTS Español</div>
            </div>
          </div>

          <nav className="nav-list">
            {[
              { id: "tts", label: "🎙️ Estudio TTS" },
              { id: "voices", label: "🧬 Biblioteca de Voces" },
              { id: "audiobooks", label: "📚 Audiolibros" },
              { id: "dubbing", label: "🎬 Doblaje de Video" },
              { id: "history", label: "🕒 Historial SQLite" },
              { id: "settings", label: "⚙️ Servidor MCP" },
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id as any)}
                className={`nav-btn ${activeTab === tab.id ? "active" : ""}`}
              >
                {tab.label}
              </button>
            ))}
          </nav>
        </div>

        <div className="status-panel">
          <div className="badge-offline">● 100% Modo Offline</div>
          <div style={{ color: "var(--text-muted)" }}>
            MCP/REST: {mcpRunning ? "127.0.0.1:8765" : "Apagado"}
          </div>
          <div style={{ color: "var(--neon-cyan)", fontSize: "0.73rem" }}>{statusMsg}</div>
        </div>
      </aside>

      {/* Área Principal */}
      <main className="main-area">
        <div className="header-bar">
          <h1>
            {activeTab === "tts" && "Estudio de Síntesis Vocal en Español"}
            {activeTab === "voices" && "Biblioteca y Clonación de Voces"}
            {activeTab === "audiobooks" && "Generador de Audiolibros Offline"}
            {activeTab === "dubbing" && "Doblaje Automático de Video"}
            {activeTab === "history" && "Historial Local de Generaciones"}
            {activeTab === "settings" && "Configuración y Puente MCP"}
          </h1>
          <span className="btn-outline" style={{ cursor: "default" }}>
            Voces activas: {profiles.length}
          </span>
        </div>

        {/* PESTAÑA 1: ESTUDIO TTS */}
        {activeTab === "tts" && (
          <section className="neon-card" style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
            <div>
              <label>Perfil de Voz Clonada</label>
              <select value={selectedVoiceId} onChange={(e) => setSelectedVoiceId(e.target.value)}>
                <option value="">-- Selecciona un perfil de voz --</option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.sample_duration_sec.toFixed(1)}s)
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label>Texto en Español (soporta ¿¡, ñ, tildes, fechas y cifras)</label>
              <textarea
                rows={5}
                value={ttsText}
                onChange={(e) => setTtsText(e.target.value)}
              />
            </div>

            <div className="grid-2" style={{ gridTemplateColumns: "1fr 1fr 1fr" }}>
              <div>
                <label>Velocidad: {speed.toFixed(2)}x</label>
                <input
                  type="range"
                  min={0.7}
                  max={1.4}
                  step={0.05}
                  value={speed}
                  onChange={(e) => setSpeed(parseFloat(e.target.value))}
                />
              </div>
              <div>
                <label>Expresividad: {temperature.toFixed(2)}</label>
                <input
                  type="range"
                  min={0.1}
                  max={1.0}
                  step={0.05}
                  value={temperature}
                  onChange={(e) => setTemperature(parseFloat(e.target.value))}
                />
              </div>
              <div>
                <label>Pausa entre frases: {pauseMs} ms</label>
                <input
                  type="range"
                  min={150}
                  max={800}
                  step={50}
                  value={pauseMs}
                  onChange={(e) => setPauseMs(parseInt(e.target.value))}
                />
              </div>
            </div>

            <div>
              <button className="btn-neon-cyan" onClick={handleSynthesize} disabled={isLoading}>
                {isLoading ? "Sintetizando voz..." : "🔊 Generar Audio con Voz Clonada"}
              </button>
            </div>

            {currentAudioPath && (
              <div className="waveform-box">
                <WaveformPlayer wavFilePath={currentAudioPath} title="Audio Sintetizado" />
              </div>
            )}
          </section>
        )}

        {/* PESTAÑA 2: BIBLIOTECA DE VOCES */}
        {activeTab === "voices" && (
          <>
            <section className="neon-card-magenta" style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
              <h2 style={{ color: "var(--neon-magenta)", fontSize: "1.15rem" }}>
                Crear Nuevo Perfil Vocal (6 a 30 segundos)
              </h2>

              <div className="grid-2">
                <div>
                  <label>Nombre de la Voz *</label>
                  <input
                    type="text"
                    value={newVoiceName}
                    onChange={(e) => setNewVoiceName(e.target.value)}
                    placeholder="Ej. Mi Voz Principal"
                  />
                </div>
                <div>
                  <label>Descripción / Tono</label>
                  <input
                    type="text"
                    value={newVoiceDesc}
                    onChange={(e) => setNewVoiceDesc(e.target.value)}
                    placeholder="Ej. Masculina grave, acento neutro"
                  />
                </div>
              </div>

              <div>
                <label>Transcripción exacta de la muestra (Zero-Shot)</label>
                <input
                  type="text"
                  value={newVoiceTranscript}
                  onChange={(e) => setNewVoiceTranscript(e.target.value)}
                  placeholder="Escribe exactamente lo que dice el audio..."
                />
              </div>

              <div className="grid-2">
                <div className="neon-card">
                  <label style={{ marginBottom: "10px" }}>Opción A: Grabar desde Micrófono</label>
                  <MicRecorder onRecordedWav={handleRecordedWav} />
                </div>

                <div className="neon-card" style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                  <label>Opción B: Ruta de Archivo de Audio (.wav / .mp3)</label>
                  <input
                    type="text"
                    value={importedAudioPath}
                    onChange={(e) => setImportedAudioPath(e.target.value)}
                    placeholder="C:\Users\...\muestra.wav"
                  />
                  <div>
                    <button
                      className="btn-neon-magenta"
                      onClick={() => requestCreateVoiceProfile()}
                      disabled={isLoading}
                    >
                      Guardar Perfil Vocal
                    </button>
                  </div>
                </div>
              </div>
            </section>

            <section className="neon-card">
              <h3 style={{ color: "var(--neon-cyan)", marginBottom: "12px" }}>
                Perfiles Vocales Guardados ({profiles.length})
              </h3>
              {profiles.length === 0 ? (
                <p style={{ color: "var(--text-muted)", fontSize: "0.9rem" }}>
                  Aún no tienes voces guardadas.
                </p>
              ) : (
                <div className="grid-2">
                  {profiles.map((p) => (
                    <div
                      key={p.id}
                      className="status-panel"
                      style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}
                    >
                      <div>
                        <strong style={{ color: "var(--neon-cyan)", fontSize: "0.95rem" }}>{p.name}</strong>
                        <div style={{ color: "var(--text-muted)" }}>
                          {p.description} • {p.sample_duration_sec.toFixed(1)}s
                        </div>
                      </div>
                      <button className="btn-outline" onClick={() => handleDeleteProfile(p.id)}>
                        Eliminar
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        )}

        {/* PESTAÑA 3: AUDIOLIBROS */}
        {activeTab === "audiobooks" && (
          <section className="neon-card" style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
            <div>
              <label>Perfil de Voz Clonada para Narración</label>
              <select value={selectedVoiceId} onChange={(e) => setSelectedVoiceId(e.target.value)}>
                <option value="">-- Selecciona una voz clonada --</option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.sample_duration_sec.toFixed(1)}s)
                  </option>
                ))}
              </select>
            </div>

            <div className="grid-2">
              <div>
                <label>Ruta del Documento (.txt, .md, .pdf, .epub)</label>
                <input
                  type="text"
                  value={bookFilePath}
                  onChange={(e) => {
                    setBookFilePath(e.target.value);
                    const clean = e.target.value.replace(/^"|"$/g, "");
                    const name = clean.split(/[/\\]/).pop()?.replace(/\.[^/.]+$/, "") || "Audiolibro";
                    setBookTitle(name);
                  }}
                  placeholder="C:\Users\mige2\Desktop\libro.txt"
                />
              </div>
              <div>
                <label>Título del Audiolibro</label>
                <input
                  type="text"
                  value={bookTitle}
                  onChange={(e) => setBookTitle(e.target.value)}
                />
              </div>
            </div>

            <div>
              <button className="btn-neon-cyan" onClick={handleGenerateAudiobook} disabled={isLoading}>
                {isLoading ? "Narrando documento..." : "📚 Generar Audiolibro Completo"}
              </button>
            </div>

            {bookOutputPath && (
              <div className="waveform-box">
                <WaveformPlayer wavFilePath={bookOutputPath} title={bookTitle || "Audiolibro"} />
              </div>
            )}
          </section>
        )}

        {/* PESTAÑA 4: DOBLAJE DE VIDEO */}
        {activeTab === "dubbing" && (
          <section className="neon-card-magenta" style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
            <div>
              <label>Voz Clonada para el Doblaje</label>
              <select value={selectedVoiceId} onChange={(e) => setSelectedVoiceId(e.target.value)}>
                <option value="">-- Selecciona una voz clonada --</option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label>Ruta del Video Local (.mp4 / .mkv)</label>
              <input
                type="text"
                value={videoFilePath}
                onChange={(e) => setVideoFilePath(e.target.value)}
                placeholder="C:\Users\mige2\Desktop\clip.mp4"
              />
            </div>

            <div>
              <button className="btn-neon-magenta" onClick={handleDubVideo} disabled={isLoading}>
                {isLoading ? "Procesando doblaje con IA..." : "🎬 Doblar Video al Español"}
              </button>
            </div>

            {dubbedVideoPath && (
              <p style={{ color: "var(--neon-lime)", fontSize: "0.9rem" }}>
                Video doblado guardado en: {dubbedVideoPath}
              </p>
            )}
          </section>
        )}

        {/* PESTAÑA 5: HISTORIAL */}
        {activeTab === "history" && (
          <section className="neon-card" style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
            {history.length === 0 ? (
              <p style={{ color: "var(--text-muted)" }}>No hay registros guardados todavía.</p>
            ) : (
              history.map((item) => (
                <div
                  key={item.id}
                  className="status-panel"
                  style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}
                >
                  <div>
                    <div style={{ color: "var(--text-muted)", fontSize: "0.75rem" }}>
                      {item.created_at} • {item.duration_sec.toFixed(1)}s • Vel: {item.speed}x
                    </div>
                    <p style={{ color: "var(--text-main)", fontSize: "0.92rem", marginTop: "4px" }}>
                      {item.input_text}
                    </p>
                  </div>
                  <button className="btn-outline" onClick={() => setCurrentAudioPath(item.output_wav_path)}>
                    ▶ Escuchar
                  </button>
                </div>
              ))
            )}
            {currentAudioPath && (
              <div className="waveform-box">
                <WaveformPlayer wavFilePath={currentAudioPath} title="Audio del Historial" />
              </div>
            )}
          </section>
        )}

        {/* PESTAÑA 6: CONFIGURACIÓN MCP */}
        {activeTab === "settings" && (
          <section className="neon-card" style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div>
                <strong style={{ color: "var(--neon-cyan)" }}>
                  Puente Local MCP / REST (127.0.0.1:8765)
                </strong>
                <p style={{ color: "var(--text-muted)", fontSize: "0.85rem", marginTop: "4px" }}>
                  Permite a Claude Desktop o scripts locales enviar texto y recibir audio sintetizado.
                </p>
              </div>
              <button className="btn-neon-cyan" onClick={handleToggleMcp}>
                {mcpRunning ? "Desactivar MCP" : "Activar MCP"}
              </button>
            </div>

            <div>
              <label>Dispositivo de Inferencia Neuronal</label>
              <select value={computeDevice} onChange={(e) => setComputeDevice(e.target.value)}>
                <option value="auto">Automático (CUDA GPU / CPU)</option>
                <option value="cuda">GPU NVIDIA (CUDA)</option>
                <option value="cpu">CPU Local</option>
              </select>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}