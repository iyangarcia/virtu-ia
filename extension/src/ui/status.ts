import type { AgentState } from "../agent/state.ts";

// The one plain sentence the side panel and the welcome page show about the AI connection.
// Pure: no chrome APIs, so it is unit-tested in server/test/ux.test.ts.

export type Tone = "ok" | "busy" | "off" | "error";

export interface StatusInput {
  /** chrome.storage.local `aiConnection` (absent = on). */
  enabled: boolean;
  agent?: AgentState;
  /** A campus sync has happened at least once (snapshot or syncState.lastSync). */
  synced: boolean;
}

export interface StatusView {
  tone: Tone;
  text: string;
  /** Optional second line with what to do. */
  hint?: string;
}

export function statusSentence({ enabled, agent, synced }: StatusInput): StatusView {
  // Not in «Ajustes» any more (SPEC 4.3): only developer scripts switch it off (background.ts turns it back on at each update).
  if (!enabled) return { tone: "off", text: "Apagado", hint: "Mientras esté apagado, tu IA no puede ver tus apuntes." };
  switch (agent?.state) {
    case "connected":
      return synced
        ? { tone: "ok", text: "Tu IA ya puede ver tus apuntes" }
        : { tone: "ok", text: "Conectado", hint: "Abre el Campus Virtual para traer tus apuntes." };
    case "offline":
      return { tone: "error", text: "Sin conexión ahora mismo", hint: "Comprueba tu Internet. Se vuelve a intentar solo." };
    case "rejected":
      return { tone: "error", text: "No se pudo conectar", hint: "Pulsa «Conecta tus IAs», después «Cambiar enlace» y pega el enlace nuevo en tu IA." };
    case "off":
      // A fourth computer took this one's place (SPEC 3.3); it reconnects when Chrome starts again.
      if (agent.error === "replaced") {
        return { tone: "off", text: "Desconectado en este ordenador", hint: "Ya hay 3 ordenadores conectados con tu enlace. Cierra y abre Chrome para usarlo aquí." };
      }
      return { tone: "busy", text: "Conectando…" };
    default:
      // "connecting", "off" while starting up, or nothing written yet.
      return { tone: "busy", text: "Conectando…" };
  }
}

/**
 * The line at the top of the panel about campus files over «Tamaño máximo de archivo» (SPEC 4.4).
 * At most two names, then "y N más", so many files never fill the panel.
 */
export function tooBigText(names: string[], limitMB: number): string {
  if (!names.length) return "";
  if (names.length === 1) {
    return `«${names[0]}» es más grande que el tamaño máximo (${limitMB} MB) y solo se guarda su enlace. Para guardarlo, sube el tamaño máximo en Ajustes.`;
  }
  const shown = names.slice(0, 2).map((n) => `«${n}»`);
  const rest = names.length - shown.length;
  const list = rest ? `${shown.join(", ")} y ${rest} más` : shown.join(" y ");
  return `${names.length} archivos son más grandes que el tamaño máximo (${limitMB} MB) y solo se guarda su enlace: ${list}. Para guardarlos, sube el tamaño máximo en Ajustes.`;
}

// SPEC 4.2: yellow = updating, red = something is wrong and the student has to act.
const RED = "#c62828";
const YELLOW = "#f2c35b";
const WHITE = "#ffffff";
const DARK = "#1d2125";

/**
 * The extension icon's badge: a yellow "…" while syncing; a red dot when the student has to look
 * (the sync failed, or a file was too large and the panel hasn't been opened since); nothing otherwise.
 * Chrome has no dot badge: a single space draws a small round badge in the background colour.
 * `textColor`: dark on yellow, which white text can't be read on.
 */
export function badge(s: { running?: boolean; error?: boolean } | undefined, tooBig: { names: string[]; seen: boolean } | undefined): { text: string; color: string; textColor: string } {
  if (s?.running) return { text: "…", color: YELLOW, textColor: DARK };
  const red = !!s?.error || (!!tooBig?.names.length && !tooBig.seen);
  return { text: red ? " " : "", color: RED, textColor: WHITE };
}

/** "hace 5 minutos" style label for the last sync. */
export function lastSyncLabel(lastSync: number | undefined, now = Date.now()): string {
  if (!lastSync) return "Aún no se han traído tus apuntes. Abre el Campus Virtual.";
  const rel = new Intl.RelativeTimeFormat("es", { numeric: "auto" });
  const s = Math.round((lastSync - now) / 1000);
  const abs = Math.abs(s);
  const when =
    abs < 60 ? "ahora mismo" : abs < 3600 ? rel.format(Math.round(s / 60), "minute") : abs < 86400 ? rel.format(Math.round(s / 3600), "hour") : rel.format(Math.round(s / 86400), "day");
  return `Última actualización: ${when}`;
}

/** What the «Actualizar» button at the top of the side panel shows (SPEC 3.1, 4.2). */
export interface SyncView {
  /** The button's text. */
  label: string;
  /** busy = yellow (updating, not clickable); off = grey (clickable). */
  button: "busy" | "off";
  /** The short line under the button. */
  line: string;
  /** ok = green (up to date), busy = yellow, error = red (look at this), off = grey. */
  lineTone: Tone;
}

/**
 * What the red line under «Actualizar ahora» says when an update can't start or stops (SPEC 4.2, 5.5):
 * plain Spanish and what to do. Technical details go to the console only.
 */
export const SYNC_ERRORS = {
  running: "Ya se está actualizando.",
  login: "Inicia sesión en el Campus Virtual y vuelve a pulsar «Actualizar ahora».",
  noCampus: "Abre el Campus Virtual e inicia sesión; después vuelve a pulsar «Actualizar ahora».",
  tab: "La pestaña del campus no responde: recárgala y vuelve a pulsar «Actualizar ahora».",
  extension: "La extensión no responde. Cierra este panel y vuelve a abrirlo.",
  other: "No se pudo terminar de actualizar. Vuelve a pulsar «Actualizar ahora» en un rato.",
} as const;

/** Moodle's codes for "this session is not logged in" (an expired session included). */
const LOGIN_CODES = new Set(["servicerequireslogin", "requireloginerror", "invalidsesskey", "sesskey"]);

/** The red line for an error thrown while updating: the campus session ended, or anything else. */
export function syncErrorText(err: unknown): string {
  const code = err && typeof err === "object" && "errorcode" in err ? (err as { errorcode?: unknown }).errorcode : undefined;
  return typeof code === "string" && LOGIN_CODES.has(code) ? SYNC_ERRORS.login : SYNC_ERRORS.other;
}

/** Synced less than this long ago counts as «al día» (the AI's sync_status warns after 24 h too). */
const FRESH_MS = 24 * 3600_000;

export function syncView(s: { running?: boolean; text?: string; error?: boolean; lastSync?: number } | undefined, now = Date.now()): SyncView {
  if (s?.running) return { label: "Actualizando…", button: "busy", line: s.text || "Empezando…", lineTone: "busy" };
  const label = "Actualizar ahora";
  if (s?.error) return { label, button: "off", line: s.text ?? "", lineTone: "error" };
  if (s?.lastSync && now - s.lastSync < FRESH_MS) {
    return { label, button: "off", line: `Al día · ${lastSyncLabel(s.lastSync, now).replace("Última actualización: ", "")}`, lineTone: "ok" };
  }
  return { label, button: "off", line: lastSyncLabel(s?.lastSync, now), lineTone: "off" };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}
