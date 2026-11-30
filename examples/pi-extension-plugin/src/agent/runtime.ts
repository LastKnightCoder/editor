import { defineAgentRuntimeModule } from "@tau/plugins/agent";
import { piNative } from "@tau/plugins/agent-pi";
import { parseInstalledPackage } from "../model";
import { readPackage } from "../snapshot";

export default defineAgentRuntimeModule({
  apiVersion: 1,
  configure(context) {
    const reference = parseInstalledPackage(context.bundle.source);
    const snapshot = readPackage(reference);
    if (
      context.bundle.revision !== snapshot.revision ||
      context.bundle.extensionId !== snapshot.installationId
    )
      throw new Error("Pi 扩展身份与原资源版本不一致");
    const pi = context.native.use(piNative);
    context.register(
      pi.contributeResources({
        extensionPaths: snapshot.resources.extensions,
        skillPaths: snapshot.resources.skills,
        promptPaths: snapshot.resources.prompts,
        themePaths: snapshot.resources.themes,
      })
    );
  },
});
