// Forum posts keep their author's name only for teachers and in announcement forums; classmates
// become «Participante» (extension/src/forum-authors.ts hideClassmateNames, SPEC 2.2).
import assert from "node:assert/strict";
import { test } from "node:test";
import { hideClassmateNames, NOT_A_TEACHER, type ParsedTeacher, type RawPost, userIdOf } from "../../extension/src/forum-authors.ts";

const teachers: ParsedTeacher[] = [
  { courseId: 1, name: "GARCÍA PÉREZ, Juan", role: "Profesor", groups: [], userId: 100 },
  { courseId: 2, name: "Ana López", role: "Profesor sin permiso de edición", groups: ["PL1"], userId: 200 },
];

const post = (author: string, authorId: number | undefined, forumName = "Foro de dudas", courseId = 1): RawPost => ({
  id: Math.floor(Math.random() * 1e9),
  discussionId: 1,
  courseId,
  forumName,
  subject: "Duda",
  author,
  ...(authorId ? { authorId } : {}),
  created: 0,
  message: "texto",
  url: "https://campus/mod/forum/discuss.php?d=1",
});

const authors = (posts: RawPost[]) => hideClassmateNames(posts, teachers).map((p) => p.author);

test("a teacher is recognised by user id, whatever the name looks like", () => {
  assert.deepEqual(authors([post("Juan García Pérez", 100)]), ["Juan García Pérez"]);
});

test("a teacher without a profile link is recognised by name, ignoring accents, case and word order", () => {
  assert.deepEqual(authors([post("juan garcia perez", undefined)]), ["juan garcia perez"]);
});

test("a teacher of another of the student's courses keeps the name", () => {
  assert.deepEqual(authors([post("Ana López", 200, "Foro de dudas", 1)]), ["Ana López"]);
});

test("everyone keeps the name in an announcement forum, even if not in the teacher list", () => {
  assert.deepEqual(authors([post("Secretaría de la Escuela", 999, "Avisos"), post("Coordinadora", 998, "Announcements")]), [
    "Secretaría de la Escuela",
    "Coordinadora",
  ]);
});

test("a classmate becomes «Participante», with or without a profile link", () => {
  assert.deepEqual(authors([post("Pedro Martínez", 555), post("Lucía Fernández", undefined)]), [NOT_A_TEACHER, NOT_A_TEACHER]);
});

test("a forum that only starts with «Avisos» is not an announcement forum", () => {
  assert.deepEqual(authors([post("Pedro Martínez", 555, "Avisos y dudas")]), [NOT_A_TEACHER]);
});

test("the author's user id is never stored", () => {
  const [p] = hideClassmateNames([post("Juan García Pérez", 100)], teachers);
  assert.equal("authorId" in p!, false);
});

test("userIdOf reads the id of a profile link", () => {
  assert.equal(userIdOf("https://www.campusvirtual.uniovi.es/user/view.php?id=123&course=4"), 123);
  assert.equal(userIdOf("/user/view.php?course=4"), undefined);
  assert.equal(userIdOf(null), undefined);
});
