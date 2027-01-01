// electron-builder's mac.sign hook for the trial Mac build: an ad-hoc signature, made without
// looking up any certificate. Apple silicon refuses an app whose fuses changed after signing.
import { createRequire } from "node:module";
import { releaseSignOptions } from "./sign-release-mac.mjs";

export async function sign(configuration) {
  const require = createRequire(import.meta.url);
  const electronBuilder = createRequire(require.resolve("electron-builder/package.json"));
  const appBuilderLib = createRequire(electronBuilder.resolve("app-builder-lib/package.json"));
  const { signAsync } = appBuilderLib("@electron/osx-sign");
  const { ignore } = releaseSignOptions(configuration);
  const inherited = configuration.optionsForFile;
  await signAsync({
    ...configuration,
    ignore,
    identity: "-",
    identityValidation: false,
    keychain: undefined,
    // Hardened runtime loads only libraries of the app's own team, and an ad-hoc signature has none.
    optionsForFile: (file) => ({
      ...(inherited ? inherited(file) : {}),
      hardenedRuntime: false,
      timestamp: "none",
    }),
  });
}
export default sign;
