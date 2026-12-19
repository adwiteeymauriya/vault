import { ref, watch, type Ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { parseEnvFile } from "~/utils/env-file";
import { decodeText } from "~/utils/file-secret";
import { useImportStore } from "~/stores/import.store";

/** Said when a certificate, keystore or other non-.env file is given. */
export function notEnvFileMessage(fileName: string): string {
  return `${fileName} isn't a .env file. To store it as a secret, use Add secret.`;
}

/**
 * Owns local .env parsing and navigation to the import review screen. A
 * file that is binary, or has no `KEY=value` line at all, is refused with
 * a pointer to Add secret, where a file becomes one secret.
 */
export function useImportSecretsDialogController(
  environmentId: Ref<string>,
  environmentName: Ref<string>,
  open: Ref<boolean>,
) {
  const route = useRoute();
  const router = useRouter();
  const importStore = useImportStore();
  const parseErrors = ref<string[]>([]);
  const fileError = ref<string | null>(null);
  const parsing = ref(false);

  watch(open, (isOpen) => {
    if (isOpen) {
      parseErrors.value = [];
      fileError.value = null;
    }
  });

  async function processFile(file: File): Promise<boolean> {
    fileError.value = null;
    parseErrors.value = [];
    parsing.value = true;
    // Read the target now: the environment can change while the file loads.
    const target = {
      projectRef: String(route.params.projectRef),
      folder: Array.isArray(route.params.folder)
        ? route.params.folder
        : undefined,
      q: route.query?.q,
      environmentId: environmentId.value,
      environmentName: environmentName.value,
    };
    try {
      const text = decodeText(new Uint8Array(await file.arrayBuffer()));
      const parsed = text === null ? null : parseEnvFile(text);
      if (
        parsed === null ||
        (parsed.entries.length === 0 && parsed.errors.length > 0)
      ) {
        fileError.value = notEnvFileMessage(file.name);
        return false;
      }
      importStore.begin({
        projectRef: target.projectRef,
        folder: target.folder,
        environmentId: target.environmentId,
        environmentName: target.environmentName,
        fileName: file.name,
        entries: parsed.entries,
        errors: parsed.errors,
      });
      const failure = await router.push({
        ...(target.q ? { query: { q: target.q } } : {}),
        name: "environment-import",
        params: {
          ...(target.folder ? { folder: target.folder } : {}),
          projectRef: target.projectRef,
          environmentName: target.environmentName,
        },
      });
      if (failure) {
        // The review screen never opened, so don't leave the file staged.
        importStore.clear();
        return false;
      }
      return true;
    } catch {
      // A navigation guard that throws lands here too, after the file was
      // staged, and the review screen never opened.
      importStore.clear();
      fileError.value = "The file could not be read.";
      return false;
    } finally {
      parsing.value = false;
    }
  }

  return { parseErrors, fileError, parsing, processFile };
}
