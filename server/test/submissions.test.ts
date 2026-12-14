// The student's own submissions (SPEC 2.2, 7.12): only their status and file names are kept, never their content.
import assert from "node:assert/strict";
import { test } from "node:test";

// Non-literal import keeps the extension's DOM types out of the server tsconfig.
const src = "../../extension/src";
const { linkedFiles, submissionSummary, withoutOwnSubmission } = await import(`${src}/activity.ts`);

const base = { cmid: 9, courseId: 7, section: "Prácticas", name: "Proyecto" };

test("linkedFiles skips the student's submitted files and keeps the teacher's", () => {
  const links = [
    { href: "https://campus.test/pluginfile.php/5/mod_assign/introattachment/0/enunciado.pdf", textContent: "enunciado.pdf" },
    { href: "https://campus.test/pluginfile.php/5/assignsubmission_file/submission_files/77/mi_entrega.pdf", textContent: "mi_entrega.pdf" },
    { href: "https://campus.test/pluginfile.php/5/assignsubmission_onlinetext/submissions_onlinetext/77/foto.png", textContent: "" },
  ];
  const region = { querySelectorAll: () => links };
  const files = linkedFiles(region, base);
  assert.deepEqual(files.map((f: { filename: string }) => f.filename), ["enunciado.pdf"]);
});

test("submissionSummary keeps status rows and file names, in Spanish and English, and drops the rest", () => {
  const es = submissionSummary([
    { label: " Estado de la entrega ", value: "Enviado para calificar", files: [] },
    { label: "Estado de la calificación", value: "Sin calificar", files: [] },
    { label: "Tiempo restante", value: "La tarea fue enviada 2 horas antes de la fecha límite", files: [] },
    { label: "Última modificación", value: "viernes, 30 de octubre de 2026, 02:19", files: [] },
    { label: "Archivos enviados", value: "examen.zip 30 de octubre de 2026, 02:19", files: ["examen.zip"] },
    { label: "Texto en línea", value: "Lo que escribió el estudiante", files: [] },
    { label: "Comentarios de la entrega", value: "Comentarios (1)", files: [] },
  ]);
  assert.equal(
    es,
    "Tu entrega: Enviado para calificar · Calificación: Sin calificar · Tiempo restante: La tarea fue enviada 2 horas antes de la fecha límite" +
      " · Última modificación: viernes, 30 de octubre de 2026, 02:19 · Archivos entregados: examen.zip",
  );
  assert.doesNotMatch(es, /escribió|Comentarios/);
  const en = submissionSummary([
    { label: "Submission status", value: "No attempt", files: [] },
    { label: "Grading status", value: "Not graded", files: [] },
    { label: "Due date", value: "Friday, 30 October 2026, 10:30", files: [] },
    { label: "Online text", value: "my essay", files: [] },
  ]);
  assert.equal(en, "Tu entrega: No attempt · Calificación: Not graded · Fecha de entrega: Friday, 30 October 2026, 10:30");
  assert.equal(submissionSummary([{ label: "Algo nuevo", value: "x", files: [] }]), "");
});

/** Minimal element: rows of the submission table, plus a clone whose submission tables can be removed. */
function assignmentRegion(rows: Array<{ th: string; td: string; hrefs?: string[] }>) {
  const removed: string[] = [];
  const tables = [{ remove: () => removed.push("table") }];
  const trs = rows.map(({ th, td, hrefs = [] }) => ({
    querySelector: (s: string) => (s === "th" ? { textContent: th } : s === "td" ? { textContent: td } : null),
    querySelectorAll: () => hrefs.map((h) => ({ getAttribute: () => h })),
  }));
  const region = {
    querySelector: () => (rows.length ? tables[0] : null),
    querySelectorAll: () => trs,
    cloneNode: () => ({ copy: true, querySelectorAll: () => tables }),
  };
  return { region, removed };
}

test("withoutOwnSubmission returns a copy without the submission tables and the summary line", () => {
  const { region, removed } = assignmentRegion([
    { th: "Estado de la entrega", td: "  Enviado   para calificar " },
    { th: "Archivos enviados", td: "Gr%C3%A1fos.zip", hrefs: ["https://campus.test/pluginfile.php/5/assignsubmission_file/submission_files/77/Gra%CC%81fos.zip?forcedownload=1", "https://campus.test/pluginfile.php/5/assignsubmission_file/submission_files/77/Gra%CC%81fos.zip"] },
    { th: "Texto en línea", td: "privado" },
  ]);
  const out = withoutOwnSubmission(region);
  assert.equal(out.summary, "Tu entrega: Enviado para calificar · Archivos entregados: Gráfos.zip");
  assert.equal(out.region.copy, true);
  assert.deepEqual(removed, ["table"]);
});

test("withoutOwnSubmission leaves pages without a submission untouched", () => {
  const { region } = assignmentRegion([]);
  const out = withoutOwnSubmission(region);
  assert.equal(out.region, region);
  assert.equal(out.summary, "");
});
