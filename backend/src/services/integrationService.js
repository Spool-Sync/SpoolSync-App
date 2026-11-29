import { readdir, readFile, copyFile } from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import { resetSecretKeyCache } from "../utils/connectionSecrets.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INTEGRATIONS_DIR = path.resolve(__dirname, "../../integrations/printers");

export async function listTypes() {
  try {
    const files = await readdir(INTEGRATIONS_DIR);
    const jsonFiles = files.filter((f) => f.endsWith(".json"));
    const types = await Promise.all(
      jsonFiles.map(async (file) => {
        const content = await readFile(
          path.join(INTEGRATIONS_DIR, file),
          "utf-8",
        );
        const config = JSON.parse(content);
        return {
          id: config.id,
          name: config.name,
          displayName: config.displayName ?? config.name,
          version: config.version,
          description: config.description,
          connectionFields: config.connection_fields || [],
          capabilities: config.capabilities || {},
          statusDisplayLabels: config.status_display_labels || {},
        };
      }),
    );
    return types;
  } catch {
    return [];
  }
}

export async function getFeatures(typeId) {
  try {
    const filePath = path.join(INTEGRATIONS_DIR, `${typeId}.json`);
    const content = await readFile(filePath, "utf-8");
    const config = JSON.parse(content);
    return Array.isArray(config.features) ? config.features : [];
  } catch {
    return [];
  }
}

export async function getIntegration(typeId) {
  try {
    const filePath = path.join(INTEGRATIONS_DIR, `${typeId}.json`);
    const content = await readFile(filePath, "utf-8");
    const config = JSON.parse(content);
    return buildIntegrationAdapter(config);
  } catch {
    return null;
  }
}

export async function getTypeStatus(typeId) {
  const integration = await getIntegration(typeId);
  if (!integration)
    return { typeId, valid: false, message: "Integration config not found" };
  return { typeId, valid: true };
}

export async function installConfig(uploadedFilePath) {
  const content = await readFile(uploadedFilePath, "utf-8");
  const config = JSON.parse(content);

  if (!config.id || !config.name) {
    throw Object.assign(
      new Error("Invalid integration config: missing id or name"),
      { status: 400 },
    );
  }

  const dest = path.join(INTEGRATIONS_DIR, `${config.id}.json`);
  await copyFile(uploadedFilePath, dest);
  resetSecretKeyCache();
  return { id: config.id, name: config.name, installed: true };
}

function buildIntegrationAdapter(config) {
  async function fetchEndpoint(connectionDetails, endpointKey) {
    const endpoint = config.api.endpoints[endpointKey];
    if (!endpoint) return null;

    const baseUrl = connectionDetails.base_url || config.api.base_url;
    // Replace path parameters like {printer_uuid} from connectionDetails
    const resolvedEndpoint = endpoint.replace(/\{(\w+)\}/g, (_, key) => connectionDetails[key] || "");
    const url = `${baseUrl}${resolvedEndpoint}`;
    const headers = { ...config.api.request_options?.headers };

    if (config.api.authentication.type === "apiKey" && connectionDetails.apiKey) {
      const scheme = config.api.authentication.scheme || "Bearer";
      headers["Authorization"] = `${scheme} ${connectionDetails.apiKey}`;
    } else if (config.api.authentication.type === "headerKey" && connectionDetails.apiKey) {
      // Custom header key auth — used by PrusaLink (X-Api-Key) and similar local APIs
      const headerName = config.api.authentication.header || "X-Api-Key";
      headers[headerName] = connectionDetails.apiKey;
    } else if (config.api.authentication.type === "basicAuth" && connectionDetails.username) {
      const encoded = Buffer.from(`${connectionDetails.username}:${connectionDetails.password || ""}`).toString("base64");
      headers["Authorization"] = `Basic ${encoded}`;
    }

    const response = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(
        (config.api.request_options?.timeout_seconds || 10) * 1000,
      ),
    });

    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }

  function resolvePath(obj, dotPath, defaultValue) {
    return (
      dotPath.split(".").reduce((acc, key) => {
        if (key === "response") return acc;
        if (key === "body") return acc;
        return acc?.[key];
      }, obj) ?? defaultValue
    );
  }

  return {
    async getStatus(connectionDetails) {
      const data = await fetchEndpoint(connectionDetails, "status");
      const raw = resolvePath(data, config.data_mapping.status.source, "UNKNOWN");
      return config.data_mapping.status.mapping?.[raw] || "UNKNOWN";
    },
    async getPrintProgress(connectionDetails) {
      const data = await fetchEndpoint(connectionDetails, "job_details");
      if (!data || !config.data_mapping.print_progress_percentage) return data;

      // Optionally fetch job info (filename, thumbnail) from a separate endpoint
      let jobInfo = null;
      if (config.api.endpoints.job_info) {
        try { jobInfo = await fetchEndpoint(connectionDetails, "job_info"); } catch { /* non-fatal */ }
      }

      function mapped(key, fallback = null) {
        return config.data_mapping[key]
          ? resolvePath(data, config.data_mapping[key].source, config.data_mapping[key].default ?? fallback)
          : fallback;
      }

      return {
        raw: data,
        // Core progress
        progress:      mapped("print_progress_percentage", 0),
        timeRemaining: mapped("time_remaining_seconds"),
        timePrinting:  mapped("time_printing_seconds"),
        filament:      mapped("filament_material"),
        // Temperatures
        tempBed:       mapped("temp_bed"),
        targetBed:     mapped("target_bed"),
        tempNozzle:    mapped("temp_nozzle"),
        targetNozzle:  mapped("target_nozzle"),
        // Motion / overrides
        axisZ:         mapped("axis_z"),
        speed:         mapped("speed"),
        flow:          mapped("flow"),
        // Fans
        fanHotend:     mapped("fan_hotend"),
        fanPrint:      mapped("fan_print"),
        // Multi-material filament change countdown
        filamentChangeIn: mapped("filament_change_in"),
        // File info from job_info endpoint
        fileName:      jobInfo?.file?.display_name ?? jobInfo?.file?.name ?? null,
        // storagePath is e.g. "usb/3DBENC~2.BGC" — usable in the thumbnail proxy and file ops
        storagePath:   jobInfo?.file
          ? [(jobInfo.file.path ?? '').replace(/^\/+|\/+$/g, ''), jobInfo.file.name ?? ''].filter(Boolean).join('/')
          : null,
      };
    },
    async getPrinterModel(connectionDetails) {
      const data = await fetchEndpoint(connectionDetails, "printer_model");
      return resolvePath(
        data,
        config.data_mapping.printer_model?.source,
        config.data_mapping.printer_model?.default,
      );
    },
  };
}
