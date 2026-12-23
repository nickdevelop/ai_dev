import {
  AcpHostManager,
  AcpSharedHost,
  type AcpNormalizedEmit,
  type AcpRunRequest,
  type AcpRunResult,
} from "./host.ts";

export {
  AcpHostManager,
  AcpSharedHost,
  type AcpNormalizedEmit,
  type AcpRunRequest,
  type AcpRunResult,
};

const defaultHostManager = new AcpHostManager();

export async function runAcpTurn(req: AcpRunRequest): Promise<AcpRunResult> {
  return defaultHostManager.runTurn(req);
}

export async function closeDefaultAcpHosts(): Promise<void> {
  await defaultHostManager.closeAll();
}
