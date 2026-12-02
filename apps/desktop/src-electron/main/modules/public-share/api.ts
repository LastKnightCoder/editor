import type {
  ApprovePairingRequest,
  CancelShareRequest,
  ClaimSpaceResponse,
  CreatePairingResponse,
  ListSharesResponse,
  LookupSpaceResponse,
  MergeSpacesResponse,
  OperationStatus,
  PairingStatus,
  PendingPairing,
  PreparePublishRequest,
  PreparePublishResponse,
  RegisterDeviceResponse,
  ShareErrorCode,
  ShareReceipt,
  SpaceDevice,
  SpaceInfo,
  SpaceUsage,
  UploadObjectResponse,
} from "@tau/share-cloudflare/contracts";
import type { DeviceCredentials } from "./store";

export const DEFAULT_SHARE_ORIGIN = "https://share.taunote.app";

export type ShareFetch = (input: string, init?: RequestInit) => Promise<Response>;

export class ShareApiError extends Error {
  constructor(
    readonly code: ShareErrorCode | "NETWORK" | "BAD_RESPONSE",
    message: string,
    readonly status: number,
    readonly details?: unknown
  ) {
    super(message);
  }
}

export const isNetworkError = (error: unknown) =>
  error instanceof ShareApiError && error.code === "NETWORK";

const JSON_TIMEOUT_MS = 15_000;
const UPLOAD_TIMEOUT_MS = 120_000;

/** 分享服务的私有接口；设备凭据只在请求头里出现，不进入日志与返回值。 */
export class PublicShareApi {
  constructor(
    readonly origin: string,
    private readonly fetch: ShareFetch
  ) {}

  private async request<T>(
    method: string,
    path: string,
    options: {
      device?: DeviceCredentials;
      body?: unknown;
      raw?: { bytes: Uint8Array; mediaType: string };
      signal?: AbortSignal;
    } = {}
  ): Promise<T> {
    const headers: Record<string, string> = {};
    if (options.device)
      headers.Authorization = `Bearer ${options.device.deviceId}:${options.device.secret}`;
    let body: BodyInit | undefined;
    if (options.raw) {
      headers["Content-Type"] = options.raw.mediaType;
      body = options.raw.bytes as unknown as BodyInit;
    } else if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(options.body);
    }
    const timeout = AbortSignal.timeout(options.raw ? UPLOAD_TIMEOUT_MS : JSON_TIMEOUT_MS);
    let response: Response;
    try {
      response = await this.fetch(this.origin + "/api/v1" + path, {
        method,
        headers,
        body,
        signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
      });
    } catch (error) {
      if (options.signal?.aborted) throw options.signal.reason ?? error;
      throw new ShareApiError("NETWORK", "连不上分享服务，请检查网络后重试", 0);
    }
    const parsed = (await response.json().catch(() => null)) as {
      data?: T;
      error?: { code?: ShareErrorCode; message?: string; details?: unknown };
    } | null;
    if (response.ok && parsed && parsed.data !== undefined) return parsed.data;
    if (parsed?.error?.code)
      throw new ShareApiError(
        parsed.error.code,
        parsed.error.message || `分享服务请求失败（${response.status}）`,
        response.status,
        parsed.error.details
      );
    throw new ShareApiError(
      "BAD_RESPONSE",
      `分享服务响应无效（${response.status}）`,
      response.status
    );
  }

  registerDevice(name: string) {
    return this.request<RegisterDeviceResponse>("POST", "/devices", { body: { name } });
  }
  claimSpace(device: DeviceCredentials, sourceId: string) {
    return this.request<ClaimSpaceResponse>("POST", "/spaces/claim", {
      device,
      body: { sourceId },
    });
  }
  /** 只读查询来源对应的空间与本机授权，不创建空间。 */
  lookupSpace(device: DeviceCredentials, sourceId: string) {
    return this.request<LookupSpaceResponse>(
      "GET",
      `/spaces/lookup?sourceId=${encodeURIComponent(sourceId)}`,
      { device }
    );
  }
  space(device: DeviceCredentials, spaceId: string) {
    return this.request<SpaceInfo>("GET", `/spaces/${encodeURIComponent(spaceId)}`, { device });
  }
  async listShares(device: DeviceCredentials, spaceId: string) {
    const shares: ListSharesResponse["shares"] = [];
    let usage: SpaceUsage | undefined;
    let cursor: string | null = null;
    const seen = new Set<string>();
    do {
      const page: ListSharesResponse = await this.request<ListSharesResponse>(
        "GET",
        `/spaces/${encodeURIComponent(spaceId)}/shares${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
        { device }
      );
      shares.push(...page.shares);
      usage = page.usage;
      cursor = page.nextCursor;
      if (cursor && seen.has(cursor))
        throw new ShareApiError("BAD_RESPONSE", "分享列表分页异常", 200);
      if (cursor) seen.add(cursor);
    } while (cursor);
    return { shares, usage: usage! };
  }
  createPairing(device: DeviceCredentials, sourceId: string) {
    return this.request<CreatePairingResponse>("POST", "/pairings", { device, body: { sourceId } });
  }
  pairingStatus(device: DeviceCredentials, pairingId: string) {
    return this.request<PairingStatus>("GET", `/pairings/${encodeURIComponent(pairingId)}`, {
      device,
    });
  }
  pendingPairings(device: DeviceCredentials, spaceId: string) {
    return this.request<PendingPairing[]>(
      "GET",
      `/spaces/${encodeURIComponent(spaceId)}/pairings`,
      {
        device,
      }
    );
  }
  decidePairing(
    device: DeviceCredentials,
    spaceId: string,
    pairingId: string,
    approve: boolean,
    code: string
  ) {
    const body: ApprovePairingRequest | Record<string, never> = approve ? { code } : {};
    return this.request<PairingStatus>(
      "POST",
      `/spaces/${encodeURIComponent(spaceId)}/pairings/${encodeURIComponent(pairingId)}/${approve ? "approve" : "reject"}`,
      { device, body }
    );
  }
  devices(device: DeviceCredentials, spaceId: string) {
    return this.request<SpaceDevice[]>("GET", `/spaces/${encodeURIComponent(spaceId)}/devices`, {
      device,
    });
  }
  revokeDevice(device: DeviceCredentials, spaceId: string, deviceId: string) {
    return this.request<unknown>(
      "DELETE",
      `/spaces/${encodeURIComponent(spaceId)}/devices/${encodeURIComponent(deviceId)}`,
      { device }
    );
  }
  mergeSpaces(
    device: DeviceCredentials,
    operationId: string,
    sourceSpaceId: string,
    targetSpaceId: string
  ) {
    return this.request<MergeSpacesResponse>("POST", "/spaces/merge", {
      device,
      body: { operationId, sourceSpaceId, targetSpaceId },
    });
  }
  prepare(device: DeviceCredentials, spaceId: string, input: PreparePublishRequest) {
    return this.request<PreparePublishResponse>(
      "POST",
      `/spaces/${encodeURIComponent(spaceId)}/publishes`,
      {
        device,
        body: input,
      }
    );
  }
  upload(
    device: DeviceCredentials,
    publishId: string,
    object: { sha256: string; bytes: Uint8Array; mediaType: string },
    signal?: AbortSignal
  ) {
    return this.request<UploadObjectResponse>(
      "PUT",
      `/publishes/${encodeURIComponent(publishId)}/objects/${object.sha256}`,
      { device, raw: { bytes: object.bytes, mediaType: object.mediaType }, signal }
    );
  }
  commit(device: DeviceCredentials, publishId: string) {
    return this.request<ShareReceipt>(
      "POST",
      `/publishes/${encodeURIComponent(publishId)}/commit`,
      {
        device,
      }
    );
  }
  stopPublish(device: DeviceCredentials, publishId: string) {
    return this.request<OperationStatus>("DELETE", `/publishes/${encodeURIComponent(publishId)}`, {
      device,
    });
  }
  operation(device: DeviceCredentials, operationId: string) {
    return this.request<OperationStatus>("GET", `/operations/${encodeURIComponent(operationId)}`, {
      device,
    });
  }
  cancelShare(
    device: DeviceCredentials,
    spaceId: string,
    shareId: string,
    observedRevision: number
  ) {
    const body: CancelShareRequest = { observedRevision };
    return this.request<{ shareId: string; authorState: "cancelled"; usage: SpaceUsage }>(
      "POST",
      `/spaces/${encodeURIComponent(spaceId)}/shares/${encodeURIComponent(shareId)}/cancel`,
      { device, body }
    );
  }
}
