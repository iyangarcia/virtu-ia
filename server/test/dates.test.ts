import assert from "node:assert/strict";
import { test } from "node:test";
import { examLabel, findDates } from "../../shared/dates.ts";

const posted = new Date("2026-11-10T09:00:00Z");

test("Spanish long date with year and time, classified as exam", () => {
  const [d] = findDates("El examen final será el 15 de enero de 2027 a las 10:00 en el aula A-3.", posted);
  assert.deepEqual({ date: d?.date, time: d?.time, kind: d?.kind }, { date: "2027-01-15", time: "10:00", kind: "exam" });
});

test("infers next year for a January date posted in November", () => {
  const [d] = findDates("Parcial: 20 de enero", posted);
  assert.equal(d?.date, "2027-01-20");
});

test("numeric date as deadline", () => {
  const [d] = findDates("La fecha límite de entrega de la práctica 2 es el 01/12/2026 23:59.", posted);
  assert.equal(d?.date, "2026-12-01");
  assert.equal(d?.time, "23:59");
  assert.equal(d?.kind, "deadline");
});

test("exam and deadline in the same post are classified separately", () => {
  const found = findDates(
    "El examen parcial será el 20 de enero a las 9:30 en el aula B-2. La entrega de la práctica es el 15/12.",
    posted,
  );
  assert.deepEqual(
    found.map((d) => [d.date, d.kind]).sort(),
    [["2026-12-15", "deadline"], ["2027-01-20", "exam"]],
  );
});

test("'prácticas' alone (internships) is not a deadline", () => {
  const [d] = findDates("Prácticas en empresa: entrevistas el 18 de noviembre.", posted);
  assert.equal(d?.kind, "other");
});

test("ISO date is read whole, not as a day/month fragment", () => {
  const found = findDates("Examen: 2027-01-12", posted);
  assert.deepEqual(found.map((d) => d.date), ["2027-01-12"]);
});

test("ignores times that look like dates and invalid dates", () => {
  assert.equal(findDates("Nos vemos a las 10.30 en clase", posted).length, 0);
  assert.equal(findDates("Versión 31/02", posted).length, 0);
});

test("rooms and offices are not dates: AULA A-2-02, despacho D-2-04 (SPEC 7.3)", () => {
  const exam = findDates("El examen parcial de Lógica tendrá lugar el VIERNES 20/11/2026 a las 14:00. Los grupos de español realizarán el examen en el AULA A-2-02.", posted);
  assert.deepEqual(exam.map((d) => d.date), ["2026-11-20"]);
  const review = findDates("La revisión tendrá lugar el lunes 23 a partir de las 10:30 en el despacho D-2-04.", posted);
  assert.deepEqual(review, []);
  assert.deepEqual(findDates("Examen en el aula 1-05, sala 3/12.", posted), []);
  // Dates written with dashes still count.
  assert.deepEqual(findDates("Entrega el 15-01-2027.", posted).map((d) => d.date), ["2027-01-15"]);
  assert.deepEqual(findDates("Examen: 2-02-2027", posted).map((d) => d.date), ["2027-02-02"]);
});

test("school notices (becas, movilidad) are not exams; a real exam still is (SPEC 7.3)", () => {
  const sepi = findDates(
    "Nueva convocatoria beca Fundación SEPI\nEstimados estudiantes: Os comunicamos una nueva convocatoria de becas de la Fundación SEPI. El inicio de la beca está previsto para el 1 de marzo de 2027. Las entrevistas se realizarán a partir del día 22 de enero de 2027. Recepción de solicitudes hasta el domingo 10 de enero de 2027.",
    posted,
  );
  assert.ok(sepi.length > 0 && sepi.every((d) => d.kind !== "exam"), JSON.stringify(sepi.map((d) => d.kind)));
  const [exam] = findDates("Convocatoria de enero: el examen final será el 15 de enero de 2027.", posted);
  assert.equal(exam?.kind, "exam");
  const [makeup] = findDates("Recuperación del parcial para quien tenga beca deportiva: 20 de enero de 2027.", posted);
  assert.equal(makeup?.kind, "exam");
});

test("examLabel: the same exam written two ways gets one label; no label when the text doesn't say (SPEC 7.3)", () => {
  assert.equal(examLabel("os confirmamos que el segundo parcial de teoría se realizará el jueves "), "2|teoria");
  assert.equal(examLabel("Parcial 1 de Prácticas: 13/11/2026: Tanda 1: 09:00 a 11:00 Parcial 2 de Teoría: "), "2|teoria");
  assert.equal(examLabel("El 2º examen de laboratorio será el "), "2|practicas");
  assert.equal(examLabel("El examen final será el "), "final|");
  assert.equal(examLabel("Parcial 1 de Teoría: 10/11/2026 13:30 y la revisión el "), undefined, "a label before an earlier date belongs to that date");
  assert.equal(examLabel("La revisión será el "), undefined);
});
