// «Conecta tus IAs» (SPEC 4.1): the extension's only page of its own. Opened on install (it is the
// welcome page) and from the side panel's connect button. It holds the privacy and «no oficial» notes,
// «Abrir el Campus Virtual», one button per AI, the link with Copiar / Cambiar, and the phone note.
// Everything is built with textContent.
import { send } from "./messages.ts";
import { AGENT_KEYS, type AgentState } from "./agent/state.ts";
import { AI_SPECS, autoConnect, DEV_AUTOFILL_KEY } from "./autofill/index.ts";
import type { AiId, FillResult } from "./autofill/types.ts";
import { copyText, flash, h } from "./ui/dom.ts";
import { currentLink } from "./ui/link.ts";

const CAMPUS_URL = "https://www.campusvirtual.uniovi.es/";
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** SPEC 3.4 order: the best option first. */
const ORDER: AiId[] = ["chatgpt", "claude", "gemini"];

/** What the AI's box says after its button filled the form; a function when it depends on how far the fill got. */
const DONE: Record<AiId, string | ((result: FillResult) => string)> = {
  chatgpt: "Listo: en la pestaña de ChatGPT revisa los datos (Autenticación: «Sin autenticación»), marca el aviso y pulsa tú «Crear como complemento».",
  claude: "Listo: en la pestaña de Claude revisa los datos y pulsa tú «Continue» (o «Añadir»).",
  gemini: (r) =>
    r.advanced
      ? "Enlace pegado: en la pestaña de Gemini marca tú el aviso y pulsa «Connect». Después escribo yo el nombre; revísalo y pulsa «Connect» otra vez."
      : r.name
        ? "Listo: en la pestaña de Gemini revisa los datos y pulsa tú el botón para añadirla."
        : "Enlace pegado: en la pestaña de Gemini pulsa «Next», marca el aviso y pulsa «Connect». Después escribo yo el nombre.",
};

const FAIL = "No pude rellenarlo solo: el enlace está copiado, pégalo en el campo URL (Ctrl+V)";

/** The link as last read; kept here so a click can copy it at once. */
let link = "";
/** Dev/test only: local look-alike pages that replace an AI's real start page (see autofill/index.ts). */
let devUrls: Partial<Record<AiId, string>> = {};

/** One AI: its button and, after a click, the box that says what happened. */
function aiButton(id: AiId): HTMLElement {
  const spec = AI_SPECS[id];
  const done = DONE[id];
  const result = h("div", { class: "result", role: "status", hidden: "" });
  const button = h("button", { class: "big", type: "button", "data-ai": id }, `Conectar ${spec.label}`);

  button.addEventListener("click", () => {
    // Both start inside the click: the clipboard needs this page focused (the AI tab takes it next)
    // and permissions.request needs the click itself.
    const copied = copyText(link);
    const dev = devUrls[id];
    const permission = dev ? Promise.resolve(true) : chrome.permissions.request({ origins: [spec.origin] });
    button.disabled = true;
    result.hidden = true;
    delete result.dataset.outcome;
    void (async () => {
      await copied;
      const outcome = await autoConnect(spec, link, permission, dev ?? spec.startUrl);
      result.hidden = false;
      result.className = `result ${outcome.ok ? "ok" : "error"}`;
      result.textContent = !outcome.ok ? FAIL : typeof done === "string" ? done : done(outcome.result);
      result.dataset.outcome = outcome.ok ? "ok" : outcome.reason;
      button.disabled = false;
    })();
  });

  return h("div", { id: `card-${id}` }, button, result);
}

async function showLink(): Promise<void> {
  link = await currentLink();
  $<HTMLInputElement>("linkBox").value = link;
  const got = await chrome.storage.local.get([AGENT_KEYS.adopted, AGENT_KEYS.state]);
  const state = got[AGENT_KEYS.state] as AgentState | undefined;
  const adopted = got[AGENT_KEYS.adopted] === true && state?.state !== "rejected";
  $("connected").hidden = !adopted;
  $("more").hidden = !adopted;
  $("choose").hidden = $("steps").hidden = $("free").hidden = adopted;
}

async function loadDevUrls(): Promise<void> {
  const got = await chrome.storage.local.get(DEV_AUTOFILL_KEY);
  devUrls = (got[DEV_AUTOFILL_KEY] as typeof devUrls | undefined) ?? {};
}

$("openCampus").addEventListener("click", () => void chrome.tabs.create({ url: CAMPUS_URL }));
$("cards").replaceChildren(...ORDER.map(aiButton));
$("more").addEventListener("click", () => {
  $("more").hidden = true;
  $("steps").hidden = $("free").hidden = false;
});

$("copyLink").addEventListener("click", async () => {
  flash($("copyLink"), (await copyText(link)) ? "¡Copiado!" : "No se pudo copiar");
});
// Same two steps as «Ajustes» in the side panel: ask first, then change and copy the new link.
$("rotate").addEventListener("click", () => ($("confirmRotate").hidden = false));
$("rotateNo").addEventListener("click", () => ($("confirmRotate").hidden = true));
$("rotateYes").addEventListener("click", async () => {
  // Off while it works: a double click would change the link twice and could copy the losing one.
  const yes = $<HTMLButtonElement>("rotateYes");
  yes.disabled = true;
  try {
    const url = await send<string>({ type: "change-link" });
    link = url;
    $<HTMLInputElement>("linkBox").value = url;
    $("confirmRotate").hidden = true;
    const copied = await copyText(url);
    flash($("rotate"), copied ? "Enlace cambiado y copiado" : "Enlace cambiado", 2500);
  } catch {
    $("confirmRotate").hidden = true;
    flash($("rotate"), "No se pudo cambiar el enlace", 2500);
  } finally {
    yes.disabled = false;
  }
});

// The link changed in another tab or computer, or a test set its local pages.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  const state = changes[AGENT_KEYS.state];
  const rejectionChanged = state && [state.oldValue, state.newValue].some((v) => (v as AgentState | undefined)?.state === "rejected");
  if (AGENT_KEYS.identity in changes || AGENT_KEYS.adopted in changes || AGENT_KEYS.devRelayUrl in changes || rejectionChanged) void showLink();
  if (DEV_AUTOFILL_KEY in changes) void loadDevUrls();
});
void showLink();
void loadDevUrls();
