import { createHash } from "node:crypto";

import {
  requestOptions,
  HttpClient,
  isByteSize,
  isUnsentFailure,
  markUnsent,
  mediaType,
  requireHashedLength,
  requireKnownKeys,
  unsentBody,
  type BytesRequest,
} from "./http.js";
import {
  OutcomeUnknownError,
  TiDBLinkError,
  TiDBLinkApiError,
  ConnectionError,
} from "./errors.js";
import type { RequestOptions } from "./organization.js";

export interface UserFile {
  fileId: string;
  originalName: string;
  status: "uploading" | "ready" | "failed";
  byteSize: number | null;
  sha256: string | null;
  checksumVerification: "whole" | "part_only" | null;
  contentType: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  /**
   * `user_upload` for an upload by the owner; `session` for a file an
   * Operation of the owner's Session produced, such as an image or a binary
   * MCP tool result.
   */
  source:
    | { kind: "user_upload" }
    | { kind: "session"; sessionId: string; operationId: string };
}

export interface FileUploadCapabilities {
  protocol: "tidb-link.user-files.v2";
  inlineThreshold: number;
  maxUploadBytes: number;
  checksum: "sha-256";
}

export interface CreateFileUploadInput extends RequestOptions {
  idempotencyKey: string;
  originalName: string;
  byteSize: number;
  sha256: string;
  contentType: string | null;
}

export interface UploadFileInput extends RequestOptions {
  /** Persist with the original input before upload; reuse only for that exact file. */
  idempotencyKey: string;
  originalName: string;
  /**
   * The file. The SDK hashes and sends these bytes without copying them, so
   * leave them unchanged until the upload settles.
   */
  bytes: Uint8Array;
  contentType?: string | null;
}

export interface FileUpload {
  uploadId: string;
  file: UserFile;
  mode: "tidb-link" | "s3";
  expectedChecksumVerification: "whole";
  expiresAt: string;
  contentUrl?: string;
  uploadUrl?: {
    method: "PUT";
    url: string;
    headers: Record<string, string>;
    expiresAt: string;
  };
  partSize?: number;
  totalParts?: number;
}

export interface FileUploadStatus {
  uploadId: string;
  file: UserFile;
  mode: "tidb-link" | "s3" | "initializing";
  state: "active" | "completing" | "aborting" | "completed" | "aborted";
  expiresAt: string;
}

export interface FileUploadPart {
  number: number;
  url: string;
  size: number;
  headers: Record<string, string>;
  expiresAt: string;
}

export interface FileListOptions extends RequestOptions {
  history?: boolean;
  limit?: number;
  cursor?: string;
}
export interface FilePage {
  files: UserFile[];
  nextCursor: string | null;
}
export interface FileDownloadGrant {
  url: string;
  expiresAt: string;
  byteSize: number;
  sha256: string;
}
export type FileContent =
  | { type: "bytes"; bytes: Uint8Array; contentType: string }
  | { type: "download"; grant: FileDownloadGrant };

export interface UploadedFilePart {
  number: number;
  etag: string;
  sha256: string;
}

/**
 * `upload()` failed after it created the upload, in a byte transfer that sent
 * no body bytes: fetch failed or was aborted before reading the body, or the
 * bytes changed length after they were hashed. `cause` is the original error.
 */
export class FileUploadError extends TiDBLinkError {
  constructor(
    readonly idempotencyKey: string,
    readonly uploadId: string,
    cause: unknown,
  ) {
    super(
      "File upload failed after the upload was created; read the upload before deciding what to repeat",
      {
        ...(cause instanceof TiDBLinkError && cause.requestId
          ? { requestId: cause.requestId }
          : {}),
        cause,
      },
    );
  }
}

export class FileUploadOutcomeUnknownError extends OutcomeUnknownError {
  constructor(
    readonly idempotencyKey: string,
    readonly uploadId: string | undefined,
    cause: OutcomeUnknownError,
  ) {
    super(
      "File upload outcome is unknown; recover the original upload before transferring again",
      { ...(cause.requestId ? { requestId: cause.requestId } : {}), cause },
    );
  }
}

const uploadPath = (id: string) =>
  `/drive/uploads/${encodeURIComponent(id)}`;
interface Checksum {
  hex: string;
  base64: string;
  /** The number of bytes hashed. */
  byteLength: number;
}
/** SHA-256 of the bytes, read in place: Web Crypto's digest would copy them first. */
const digest = (bytes: Uint8Array): Checksum => {
  const value = createHash("sha256").update(bytes).digest();
  return {
    hex: value.toString("hex"),
    base64: value.toString("base64"),
    byteLength: bytes.byteLength,
  };
};
const requireBytes = (bytes: unknown): void => {
  if (!(bytes instanceof Uint8Array))
    throw new TypeError("File bytes must be a Uint8Array");
  // Another thread could change shared bytes between hashing and sending.
  if (bytes.buffer instanceof SharedArrayBuffer)
    throw new TypeError("File bytes must not be in a SharedArrayBuffer");
};
const fileReceipt = (
  value: { file?: UserFile },
  requestId: string,
): UserFile => {
  if (
    !value?.file?.fileId ||
    !["uploading", "ready", "failed"].includes(value.file.status)
  ) {
    throw new OutcomeUnknownError(
      "File operation returned no usable File; read the upload state",
      { requestId },
    );
  }
  return value.file;
};
const requireReady = (
  file: UserFile,
  byteSize: number,
  sha256: string,
): UserFile => {
  if (
    file.status !== "ready" ||
    file.byteSize !== byteSize ||
    file.sha256 !== sha256 ||
    file.checksumVerification !== "whole"
  ) {
    throw new TiDBLinkError(
      "File is not ready with the expected complete size and checksum",
    );
  }
  return file;
};

const requireActiveGrant = (expiresAt: string): void => {
  if (
    !Number.isFinite(Date.parse(expiresAt)) ||
    Date.parse(expiresAt) <= Date.now()
  )
    throw new TiDBLinkApiError({
      status: 410,
      code: "file_transfer_expired",
      message:
        "File transfer credential expired; obtain a fresh credential for the original file",
    });
};
const transferUrl = (url: URL): URL => {
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.hash
  )
    throw new TypeError(
      "File transfer URL must be HTTP(S) without embedded credentials or a fragment",
    );
  return url;
};

/**
 * GET a download URL, which carries its own authority, without the API Key.
 * One HTTPS redirect is followed.
 */
export const fetchDownload = async (
  http: HttpClient,
  url: string,
  signal: AbortSignal | undefined,
): Promise<Response> => {
  let destination = transferUrl(http.resolveUrl(url));
  signal?.throwIfAborted();
  try {
    let response = await http.fetch(destination, {
      redirect: "manual",
      ...(signal ? { signal } : {}),
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (!location)
        throw new TiDBLinkError(
          "File download redirect omitted its destination",
        );
      destination = transferUrl(new URL(location, destination));
      if (destination.protocol !== "https:")
        throw new TiDBLinkError("File download redirect requires HTTPS");
      response = await http.fetch(destination, {
        redirect: "error",
        ...(signal ? { signal } : {}),
      });
    }
    return response;
  } catch (cause) {
    if (cause instanceof TiDBLinkError) throw cause;
    throw new ConnectionError("File download could not be reached");
  }
};

export class UserFiles {
  readonly #http: HttpClient;

  constructor(http: HttpClient) {
    this.#http = http;
  }

  async capabilities(
    options?: RequestOptions,
  ): Promise<FileUploadCapabilities> {
    options = requestOptions(options);
    return (
      await this.#http.get<{ capabilities: FileUploadCapabilities }>(
        "/drive/upload-capabilities",
        options,
      )
    ).capabilities;
  }

  async createUpload(input: CreateFileUploadInput): Promise<FileUpload> {
    requireKnownKeys(
      input,
      [
        "idempotencyKey",
        "originalName",
        "byteSize",
        "sha256",
        "contentType",
        "signal",
        "requestId",
      ],
      "File upload",
    );
    if (
      typeof input.idempotencyKey !== "string" ||
      !/^[\x21-\x7e]{1,255}$/.test(input.idempotencyKey)
    )
      throw new TypeError(
        "File upload requires a stable idempotencyKey (1-255 visible ASCII characters)",
      );
    if (
      typeof input.originalName !== "string" ||
      !input.originalName ||
      input.originalName.length > 255 ||
      !Number.isSafeInteger(input.byteSize) ||
      input.byteSize < 0 ||
      !/^[a-f0-9]{64}$/.test(input.sha256) ||
      !(
        input.contentType === null ||
        (typeof input.contentType === "string" &&
          input.contentType.length <= 255)
      )
    )
      throw new TypeError(
        "File upload requires a name, nonnegative byteSize, complete SHA-256 and nullable contentType",
      );
    const { idempotencyKey, signal, requestId, ...body } = input;
    const result = await this.#http.postResponse<{ upload?: FileUpload }>(
      "/drive/uploads",
      body,
      {
        idempotencyKey,
        outcomeUnknown: true,
        ...(signal ? { signal } : {}),
        ...(requestId ? { requestId } : {}),
      },
    );
    const upload = result.data?.upload;
    if (
      !upload?.uploadId ||
      upload.file?.fileId !== upload.uploadId ||
      !["tidb-link", "s3"].includes(upload.mode) ||
      !Number.isFinite(Date.parse(upload.expiresAt)) ||
      upload.expectedChecksumVerification !== "whole"
    )
      throw new OutcomeUnknownError(
        "File creation returned no usable upload; replay the same creation identity",
        { requestId: result.requestId },
      );
    return upload;
  }

  async getUpload(
    uploadId: string,
    options?: RequestOptions,
  ): Promise<FileUploadStatus> {
    options = requestOptions(options);
    return (
      await this.#http.get<{ upload: FileUploadStatus }>(
        uploadPath(uploadId),
        options,
      )
    ).upload;
  }

  /**
   * Send the whole file of an inline upload. The SDK hashes and sends `bytes`
   * without copying them, so leave them unchanged until the call settles.
   */
  async uploadContent(
    uploadId: string,
    bytes: Uint8Array,
    options?: RequestOptions,
  ): Promise<UserFile> {
    options = requestOptions(options);
    requireBytes(bytes);
    return this.#sendContent(uploadId, bytes, digest(bytes), options);
  }

  async #sendContent(
    uploadId: string,
    bytes: Uint8Array,
    checksum: Checksum,
    options: RequestOptions,
  ): Promise<UserFile> {
    const { response, requestId } = await this.#http.rawResponse(
      `${uploadPath(uploadId)}/content`,
      {
        ...options,
        method: "PUT",
        ...this.#http.bytesRequest(
          bytes,
          {
            "content-type": "application/octet-stream",
            "content-digest": `sha-256=:${checksum.base64}:`,
          },
          checksum.byteLength,
        ),
        outcomeUnknown: true,
      },
    );
    try {
      return fileReceipt(await response.json(), requestId);
    } catch (cause) {
      if (cause instanceof OutcomeUnknownError) throw cause;
      throw new OutcomeUnknownError(
        "Inline transfer returned no usable File; read the upload state",
        { requestId, cause },
      );
    }
  }

  async presignPart(
    uploadId: string,
    number: number,
    sha256: string,
    options?: RequestOptions,
  ): Promise<FileUploadPart> {
    options = requestOptions(options);
    if (
      !Number.isSafeInteger(number) ||
      number < 1 ||
      !/^[a-f0-9]{64}$/.test(sha256)
    )
      throw new TypeError("A part requires a positive number and SHA-256");
    const result = await this.#http.postResponse<{ part?: FileUploadPart }>(
      `${uploadPath(uploadId)}/parts/${number}/presign`,
      { sha256 },
      { ...options, outcomeUnknown: true },
    );
    const part = result.data?.part;
    if (
      part?.number !== number ||
      !Number.isSafeInteger(part.size) ||
      part.size < 0 ||
      !part.url ||
      !part.headers ||
      !Number.isFinite(Date.parse(part.expiresAt))
    )
      throw new OutcomeUnknownError(
        "Part signing returned no usable grant; reconcile before transferring",
        { requestId: result.requestId },
      );
    return part;
  }

  /**
   * Send one part to its presigned URL. The SDK hashes and sends `bytes`
   * without copying them, so leave them unchanged until the call settles.
   */
  async uploadPart(
    part: FileUploadPart,
    bytes: Uint8Array,
    options?: RequestOptions,
  ): Promise<UploadedFilePart> {
    options = requestOptions(options);
    requireBytes(bytes);
    return this.#sendPart(part, bytes, digest(bytes), options);
  }

  async #sendPart(
    part: FileUploadPart,
    bytes: Uint8Array,
    checksum: Checksum,
    options: RequestOptions,
  ): Promise<UploadedFilePart> {
    if (checksum.byteLength !== part.size)
      throw new TypeError("Part bytes do not match the signed size");
    const signedChecksum = new Headers(part.headers).get(
      "x-amz-checksum-sha256",
    );
    if (signedChecksum !== checksum.base64)
      throw new TypeError("Part bytes do not match the signed checksum");
    const response = await this.transfer(
      part.url,
      part.expiresAt,
      this.#http.bytesRequest(bytes, part.headers, checksum.byteLength),
      options.signal,
    );
    const etag = response.headers.get("etag");
    await response.body?.cancel();
    if (!etag)
      throw new OutcomeUnknownError(
        "Part transfer returned no ETag; reconcile before completing",
      );
    return { number: part.number, etag, sha256: checksum.hex };
  }

  /** PUT bytes to a transfer grant, which carries its own authority. */
  private async transfer(
    url: string,
    expiresAt: string,
    request: BytesRequest,
    signal: AbortSignal | undefined,
  ): Promise<Response> {
    requireActiveGrant(expiresAt);
    const destination = transferUrl(this.#http.resolveUrl(url));
    signal?.throwIfAborted();
    let response: Response;
    try {
      response = await this.#http.fetch(destination, {
        method: "PUT",
        ...request,
        redirect: "error",
        ...(signal ? { signal } : {}),
      } as RequestInit);
    } catch (cause) {
      // The service cannot have received a transfer with no body bytes.
      const unsent = unsentBody(request.body);
      if (unsent instanceof Error) throw unsent;
      if (unsent)
        throw markUnsent(
          signal?.aborted
            ? cause
            : new ConnectionError("File transfer could not be sent", {
                cause,
              }),
        );
      throw new OutcomeUnknownError(
        "File transfer outcome is unknown; inspect the original upload",
        { cause },
      );
    }
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status >= 500 || response.status === 408)
        throw new OutcomeUnknownError(
          "File transfer outcome is unknown; inspect the original upload",
        );
      throw new TiDBLinkApiError({
        status: response.status,
        code: "file_transfer_failed",
        message: "File byte transfer was refused",
      });
    }
    return response;
  }

  async completeUpload(
    uploadId: string,
    parts?: UploadedFilePart[],
    options?: RequestOptions,
  ): Promise<UserFile> {
    options = requestOptions(options);
    const result = await this.#http.postResponse<{ file?: UserFile }>(
      `${uploadPath(uploadId)}/complete`,
      parts === undefined ? {} : { parts },
      { ...options, outcomeUnknown: true },
    );
    return fileReceipt(result.data, result.requestId);
  }

  async cancelUpload(
    uploadId: string,
    options?: RequestOptions,
  ): Promise<UserFile> {
    options = requestOptions(options);
    const result = await this.#http.deleteResponse<{ file?: UserFile }>(
      uploadPath(uploadId),
      { ...options, outcomeUnknown: true },
    );
    return fileReceipt(result.data, result.requestId);
  }

  async upload(input: UploadFileInput): Promise<UserFile> {
    requireKnownKeys(
      input,
      [
        "idempotencyKey",
        "originalName",
        "bytes",
        "contentType",
        "signal",
        "requestId",
      ],
      "File upload",
    );
    requireBytes(input.bytes);
    const { bytes, ...metadata } = input;
    const checksum = digest(bytes);
    const options = {
      ...(input.signal ? { signal: input.signal } : {}),
      ...(input.requestId ? { requestId: input.requestId } : {}),
    };
    let uploadId: string | undefined;
    try {
      const upload = await this.createUpload({
        ...metadata,
        contentType: input.contentType ?? null,
        byteSize: checksum.byteLength,
        sha256: checksum.hex,
      });
      uploadId = upload.uploadId;
      if (upload.file.status === "ready")
        return requireReady(upload.file, checksum.byteLength, checksum.hex);
      requireActiveGrant(upload.expiresAt);
      let parts: UploadedFilePart[] | undefined;
      if (upload.mode === "tidb-link") {
        if (upload.uploadUrl) {
          const grant = upload.uploadUrl;
          if (
            grant.method !== "PUT" ||
            new Headers(grant.headers).get("content-digest") !==
              `sha-256=:${checksum.base64}:`
          )
            throw new TiDBLinkError(
              "Inline upload grant does not match the complete file checksum",
            );
          const response = await this.transfer(
            grant.url,
            grant.expiresAt,
            this.#http.bytesRequest(bytes, grant.headers, checksum.byteLength),
            input.signal,
          );
          await response.body?.cancel();
        } else await this.#sendContent(uploadId, bytes, checksum, options);
      } else {
        const { partSize, totalParts } = upload;
        if (
          !partSize ||
          !Number.isSafeInteger(partSize) ||
          !Number.isSafeInteger(totalParts) ||
          totalParts !== Math.ceil(checksum.byteLength / partSize)
        )
          throw new TiDBLinkError(
            "Multipart upload plan does not cover the complete file",
          );
        parts = [];
        for (let number = 1; number <= totalParts!; number++) {
          requireHashedLength(bytes, checksum.byteLength);
          const partBytes = bytes.subarray(
            (number - 1) * partSize,
            number * partSize,
          );
          const partChecksum = digest(partBytes);
          const part = await this.presignPart(
            uploadId,
            number,
            partChecksum.hex,
            options,
          );
          parts.push(
            await this.#sendPart(part, partBytes, partChecksum, options),
          );
        }
      }
      return requireReady(
        await this.completeUpload(uploadId, parts, options),
        checksum.byteLength,
        checksum.hex,
      );
    } catch (cause) {
      if (cause instanceof OutcomeUnknownError)
        throw new FileUploadOutcomeUnknownError(
          metadata.idempotencyKey,
          uploadId,
          cause,
        );
      if (uploadId !== undefined && isUnsentFailure(cause))
        throw new FileUploadError(metadata.idempotencyKey, uploadId, cause);
      throw cause;
    }
  }

  list(options: FileListOptions = {}): Promise<FilePage> {
    requireKnownKeys(
      options,
      ["history", "limit", "cursor", "signal", "requestId"],
      "File list options",
    );
    const query = new URLSearchParams();
    if (options.history !== undefined)
      query.set("history", String(options.history));
    if (options.limit !== undefined) query.set("limit", String(options.limit));
    if (options.cursor !== undefined) query.set("cursor", options.cursor);
    return this.#http.get(
      `/files${query.size ? `?${query}` : ""}`,
      options,
    );
  }

  async get(fileId: string, options?: RequestOptions): Promise<UserFile> {
    options = requestOptions(options);
    return (
      await this.#http.get<{ file: UserFile }>(
        `/files/${encodeURIComponent(fileId)}`,
        options,
      )
    ).file;
  }

  /**
   * Delete a File, an upload or one a Session produced. This cannot be undone:
   * the File can no longer be listed, read or attached. Turns that used it keep
   * its name, size and SHA-256, and its upload's idempotencyKey can be used
   * again. An unfinished upload is aborted first; one the service is still
   * processing is refused with `upload_incomplete` (409, a `ConflictError`).
   * Sent once: after an `OutcomeUnknownError`, repeat it; a repeat that answers
   * `drive_file_not_found` shows the File was deleted.
   */
  async delete(fileId: string, options?: RequestOptions): Promise<void> {
    options = requestOptions(options);
    await this.#http.deleteResponse(`/files/${encodeURIComponent(fileId)}`, {
      ...options,
      outcomeUnknown: true,
    });
  }

  async getContent(
    fileId: string,
    options?: RequestOptions,
  ): Promise<FileContent> {
    options = requestOptions(options);
    const { response, requestId } = await this.#http.rawResponse(
      `/files/${encodeURIComponent(fileId)}/content`,
      options,
    );
    const contentType =
      response.headers.get("content-type") ?? "application/octet-stream";
    try {
      if (mediaType(response) === "application/vnd.tidb-link.file-download+json") {
        const grant: FileDownloadGrant = await response.json();
        if (
          !grant?.url ||
          !isByteSize(grant.byteSize) ||
          !/^[a-f0-9]{64}$/.test(grant.sha256) ||
          !Number.isFinite(Date.parse(grant.expiresAt))
        )
          throw new TiDBLinkError(
            "File content returned no usable download grant",
            { requestId },
          );
        return { type: "download", grant };
      }
      return {
        type: "bytes",
        bytes: new Uint8Array(await response.arrayBuffer()),
        contentType,
      };
    } catch (cause) {
      if (cause instanceof TiDBLinkError) throw cause;
      throw new ConnectionError("File content could not be read completely", {
        requestId,
      });
    }
  }

  async downloadFromGrant(
    grant: FileDownloadGrant,
    options?: RequestOptions,
  ): Promise<Uint8Array> {
    options = requestOptions(options);
    requireActiveGrant(grant.expiresAt);
    const response = await fetchDownload(this.#http, grant.url, options.signal);
    if (!response.ok) {
      await response.body?.cancel();
      throw new TiDBLinkApiError({
        status: response.status,
        code: "file_download_failed",
        message:
          "File download was refused; obtain a fresh credential if it expired",
      });
    }
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await response.arrayBuffer());
    } catch {
      throw new ConnectionError(
        "File download ended before the complete body arrived",
      );
    }
    if (
      bytes.byteLength !== grant.byteSize ||
      digest(bytes).hex !== grant.sha256
    )
      throw new TiDBLinkError(
        "Downloaded file does not match its complete size and checksum",
      );
    return bytes;
  }

  async download(
    fileId: string,
    options?: RequestOptions,
  ): Promise<Uint8Array> {
    options = requestOptions(options);
    const file = await this.get(fileId, options);
    if (
      file.status !== "ready" ||
      file.byteSize === null ||
      file.sha256 === null ||
      file.checksumVerification !== "whole"
    )
      throw new TiDBLinkError(
        "Only a ready, whole-file verified File can be downloaded",
      );
    const content = await this.getContent(fileId, options);
    if (content.type === "download") {
      if (
        content.grant.byteSize !== file.byteSize ||
        content.grant.sha256 !== file.sha256
      )
        throw new TiDBLinkError(
          "Download grant does not match the selected File",
        );
      return this.downloadFromGrant(content.grant, options);
    }
    if (
      content.bytes.byteLength !== file.byteSize ||
      digest(content.bytes).hex !== file.sha256
    )
      throw new TiDBLinkError(
        "Downloaded file does not match its complete size and checksum",
      );
    return content.bytes;
  }
}
