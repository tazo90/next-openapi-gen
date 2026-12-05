import { exec } from "node:child_process";
import util from "node:util";

import type { SchemaType } from "@workspace/openapi-core/shared/types.js";

import { getPackageManager, hasDependency } from "./package-manager.js";
import type { UiType } from "./types.js";
import {
  getDocsPageDependencies,
  getDocsPageDevDependencies,
  getDocsPageInstallFlags,
} from "./ui-registry.js";

const execPromise = util.promisify(exec);

type SpinnerLike = {
  succeed(message: string): void;
};

export async function installDependencies(
  ui: UiType,
  schema: SchemaType | SchemaType[],
  spinner: SpinnerLike,
): Promise<void> {
  const packageManager = await getPackageManager();
  const installCmd = `${packageManager} ${packageManager === "npm" ? "install" : "add"}`;

  if (ui !== "none") {
    const deps = getDocsPageDependencies(ui);
    const devDeps = getDocsPageDevDependencies(ui);
    const flags = getDocsPageInstallFlags(ui, packageManager);

    if (deps) {
      spinner.succeed(`Installing ${deps} dependencies...`);
      await execPromise(`${installCmd} ${deps} ${flags}`);
      spinner.succeed(`Successfully installed ${deps}.`);
    }

    if (devDeps) {
      const devFlag = packageManager === "npm" ? "--save-dev" : "-D";
      spinner.succeed(`Installing ${devDeps} dev dependencies...`);
      await execPromise(`${installCmd} ${devFlag} ${devDeps} ${flags}`);
      spinner.succeed(`Successfully installed ${devDeps}.`);
    }
  }

  const schemaTypes = Array.isArray(schema) ? schema : [schema];

  for (const schemaType of schemaTypes) {
    if ((schemaType === "zod" || schemaType === "valibot") && !(await hasDependency(schemaType))) {
      spinner.succeed(`Installing ${schemaType}...`);
      await execPromise(`${installCmd} ${schemaType}`);
      spinner.succeed(`Successfully installed ${schemaType}.`);
    } else if (schemaType === "typescript" && !(await hasDependency("typescript"))) {
      const devFlag = packageManager === "npm" ? "--save-dev" : "-D";
      spinner.succeed("Installing typescript...");
      await execPromise(`${installCmd} ${devFlag} typescript`);
      spinner.succeed("Successfully installed typescript.");
    }
  }
}
