import re
import numpy as np
from num2words import num2words

ABREVIATURAS_ES = {
    r"\bDr\.": "Doctor",
    r"\bDra\.": "Doctora",
    r"\bSr\.": "Señor",
    r"\bSra\.": "Señora",
    r"\bSrta\.": "Señorita",
    r"\bIng\.": "Ingeniero",
    r"\bLic\.": "Licenciado",
    r"\bProf\.": "Profesor",
    r"\bGral\.": "General",
    r"\bAv\.": "Avenida",
    r"\bBlvd\.": "Bulevar",
    r"\bNúm\.": "Número",
    r"\bNo\.": "Número",
    r"\bPág\.": "Página",
    r"\bTel\.": "Teléfono",
    r"\betc\.": "etcétera",
    r"\bvs\.": "versus",
    r"\bEE\.?\s?UU\.?": "Estados Unidos",
    r"\bCDMX\b": "Ciudad de México",
    r"\bIA\b": "inteligencia artificial",
    r"\bTTS\b": "te te ese",
    r"\bCPU\b": "ce pe u",
    r"\bGPU\b": "ge pe u",
    r"\bAPI\b": "a pe i",
    r"\bMCP\b": "eme ce pe",
    r"\bPDF\b": "pe de efe",
    r"\bEPUB\b": "e pub",
}

MESES_ES = [
    "",
    "enero",
    "febrero",
    "marzo",
    "abril",
    "mayo",
    "junio",
    "julio",
    "agosto",
    "septiembre",
    "octubre",
    "noviembre",
    "diciembre",
]


def normalizar_texto_espanol(texto: str) -> str:
    """Expande abreviaturas, siglas, fechas, monedas, porcentajes y números en español."""
    t = texto.strip()
    for patron, reemplazo in ABREVIATURAS_ES.items():
        t = re.sub(patron, reemplazo, t)

    def reemplazar_fecha(match):
        d, m, y = int(match.group(1)), int(match.group(2)), int(match.group(3))
        if 1 <= m <= 12:
            dia_txt = "primero" if d == 1 else num2words(d, lang="es")
            return f"{dia_txt} de {MESES_ES[m]} de {num2words(y, lang='es')}"
        return match.group(0)

    t = re.sub(r"\b(\d{1,2})[/-](\d{1,2})[/-](\d{4})\b", reemplazar_fecha, t)

    def reemplazar_moneda(match):
        simbolo = match.group(1)
        entero = int(match.group(2).replace(",", ""))
        centavos = match.group(3)
        unidad = (
            ("peso" if entero == 1 else "pesos")
            if simbolo == "$"
            else ("euro" if entero == 1 else "euros")
        )
        res = f"{num2words(entero, lang='es')} {unidad}"
        if centavos and int(centavos) > 0:
            res += f" con {num2words(int(centavos), lang='es')} centavos"
        return res

    t = re.sub(r"([\$€])\s?(\d{1,3}(?:,\d{3})*|\d+)(?:\.(\d{1,2}))?", reemplazar_moneda, t)

    def reemplazar_porcentaje(match):
        num_str = match.group(1).replace(",", ".")
        if "." in num_str:
            p1, p2 = num_str.split(".", 1)
            return f"{num2words(int(p1), lang='es')} punto {num2words(int(p2), lang='es')} por ciento"
        return f"{num2words(int(num_str), lang='es')} por ciento"

    t = re.sub(r"(\d+(?:[.,]\d+)?)\s?%", reemplazar_porcentaje, t)

    def reemplazar_numero(match):
        raw = match.group(0)
        try:
            if "." in raw:
                p1, p2 = raw.split(".", 1)
                return f"{num2words(int(p1), lang='es')} punto {num2words(int(p2), lang='es')}"
            return num2words(int(raw), lang="es")
        except Exception:
            return raw

    t = re.sub(r"\b\d+(?:\.\d+)?\b", reemplazar_numero, t)
    return re.sub(r"\s+", " ", t).strip()


# Alias de compatibilidad para importaciones en inglés
normalize_spanish_text = normalizar_texto_espanol


def segmentar_prosodico(texto: str, max_chars: int = 240) -> list[str]:
    """Divide textos largos respetando puntuación fuerte y comas para evitar cortes."""
    oraciones = re.split(r"(?<=[.?!;])\s+", texto.strip())
    fragmentos: list[str] = []
    for oracion in oraciones:
        oracion = oracion.strip()
        if not oracion:
            continue
        if len(oracion) <= max_chars:
            fragmentos.append(oracion)
        else:
            subpartes = re.split(r"(?<=,)\s+", oracion)
            actual = ""
            for sp in subpartes:
                if len(actual) + len(sp) + 1 <= max_chars:
                    actual = f"{actual} {sp}".strip()
                else:
                    if actual:
                        fragmentos.append(actual)
                    while len(sp) > max_chars:
                        corte = sp.rfind(" ", 0, max_chars)
                        if corte == -1:
                            corte = max_chars
                        fragmentos.append(sp[:corte].strip())
                        sp = sp[corte:].strip()
                    actual = sp
            if actual:
                fragmentos.append(actual)
    return fragmentos


def unir_con_crossfade(
    segmentos_audio: list[np.ndarray],
    sample_rate: int = 24000,
    crossfade_ms: int = 30,
    pausa_ms: int = 300,
) -> np.ndarray:
    """Concatena segmentos de audio con silencio natural y fundido cruzado lineal."""
    if not segmentos_audio:
        return np.zeros(int(sample_rate * 0.2), dtype=np.float32)
    if len(segmentos_audio) == 1:
        return segmentos_audio[0].astype(np.float32)

    cf_samples = int(sample_rate * (crossfade_ms / 1000.0))
    silencio = np.zeros(int(sample_rate * (pausa_ms / 1000.0)), dtype=np.float32)
    resultado = segmentos_audio[0].astype(np.float32)

    for seg in segmentos_audio[1:]:
        bloque = np.concatenate([silencio, seg.astype(np.float32)])
        if len(resultado) > cf_samples and len(bloque) > cf_samples and cf_samples > 0:
            fade_out = np.linspace(1.0, 0.0, cf_samples, dtype=np.float32)
            fade_in = np.linspace(0.0, 1.0, cf_samples, dtype=np.float32)
            solapado = (resultado[-cf_samples:] * fade_out) + (bloque[:cf_samples] * fade_in)
            resultado = np.concatenate([resultado[:-cf_samples], solapado, bloque[cf_samples:]])
        else:
            resultado = np.concatenate([resultado, bloque])
    return resultado