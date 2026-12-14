// «Actualizar ahora» picks a campus page with a session, not a file opened from the campus.
import assert from "node:assert/strict";
import { test } from "node:test";
import { campusTabOrder, isCampusPage } from "../../extension/src/campus-tabs.ts";

const CAMPUS = "https://www.campusvirtual.uniovi.es";

test("files opened from the campus are not campus pages", () => {
  assert.equal(isCampusPage(`${CAMPUS}/my/courses.php`), true);
  assert.equal(isCampusPage(`${CAMPUS}/login/index.php`), true);
  assert.equal(isCampusPage(`${CAMPUS}/pluginfile.php/98829/assignsubmission_file/submission_files/1/examen.pdf`), false);
  assert.equal(isCampusPage(undefined), false);
  assert.equal(isCampusPage("no es una dirección"), false);
});

test("the tab the student is looking at goes first, then the most recently used; files are skipped", () => {
  const tabs = [
    { id: 1, url: `${CAMPUS}/pluginfile.php/5/mod_resource/content/1/examen.pdf`, lastAccessed: 900 },
    { id: 2, url: `${CAMPUS}/course/view.php?id=7`, lastAccessed: 100 },
    { id: 3, url: `${CAMPUS}/my/`, lastAccessed: 500 },
    { id: undefined, url: `${CAMPUS}/my/`, lastAccessed: 999 },
    { id: 4, url: `${CAMPUS}/login/index.php`, lastAccessed: 300 },
  ];
  assert.deepEqual(campusTabOrder(tabs, 2).map((t) => t.id), [2, 3, 4]);
  assert.deepEqual(campusTabOrder(tabs).map((t) => t.id), [3, 4, 2]);
  assert.deepEqual(campusTabOrder([tabs[0]!], 1), []);
});
