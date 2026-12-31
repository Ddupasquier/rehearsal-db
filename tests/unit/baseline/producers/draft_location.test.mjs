import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { draftLocation } from "../../../../dist/src/baseline/producers/draft_location.mjs";

const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

/** A project holding these config files; the location never loads them. */
const projectWith = async (...configs) => {
  const root = await mkdtemp(join(tmpdir(), "draft-location-"));
  roots.push(root);
  for (const config of configs) {
    await mkdir(join(root, config, ".."), { recursive: true });
    await writeFile(join(root, config), "export default {};\n");
  }
  return root;
};
const locate = (projectRoot, config) =>
  draftLocation({ projectRoot, configPath: join(projectRoot, config) });

it("keeps the default config's drafted files in rehearsal/, named or not", async () => {
  for (const config of [
    "rehearsal.config.mjs",
    "infrastructure/rehearsal/rehearsal.config.ts",
  ]) {
    const root = await projectWith(config);
    expect(await locate(root, config)).toEqual({
      folder: "rehearsal",
      configFlag: "",
    });
  }
});

it.each([
  [
    "rehearsal.publication.config.mjs",
    "rehearsal/publication",
    " --config=rehearsal.publication.config.mjs",
  ],
  [
    "infrastructure/rehearsal/publication/rehearsal.config.mjs",
    "rehearsal/publication",
    " --config=infrastructure/rehearsal/publication/rehearsal.config.mjs",
  ],
  [
    "configs/read-model.config.ts",
    "rehearsal/read-model",
    " --config=configs/read-model.config.ts",
  ],
  [
    "my configs/rehearsal.notes.config.mjs",
    "rehearsal/notes",
    " --config='my configs/rehearsal.notes.config.mjs'",
  ],
])(
  "gives %s a folder of its own and names it in the printed command",
  async (config, folder, configFlag) => {
    const root = await projectWith("rehearsal.config.mjs", config);
    expect(await locate(root, config)).toEqual({ folder, configFlag });
  },
);

it.each([
  // The default config's other spelling beside it has no name of its own.
  "rehearsal.config.js",
  "rehearsal.my notes.config.mjs",
  "rehearsal...config.mjs",
])("refuses to guess a folder for %s", async (config) => {
  const root = await projectWith("rehearsal.config.mjs", config);
  await expect(locate(root, config)).rejects.toMatchObject({
    code: "BASELINE_DRAFT_CONFIG_UNNAMED",
    category: "configuration_invalid",
  });
});
