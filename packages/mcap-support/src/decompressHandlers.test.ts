// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { loadDecompressHandlers } from "./decompressHandlers";
import { loadZstdDecompress } from "./zstd";

vi.mock("./zstd", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./zstd")>();
  return { ...actual, loadZstdDecompress: vi.fn(actual.loadZstdDecompress) };
});

const TEXT = "hello hello hello hello lz4";
// LZ4 frame of TEXT, made with python lz4.frame.compress(block_linked=False)
const FRAME = new Uint8Array([
  4, 34, 77, 24, 104, 64, 27, 0, 0, 0, 0, 0, 0, 0, 250, 15, 0, 0, 0, 108, 104, 101, 108, 108, 111,
  32, 6, 0, 80, 111, 32, 108, 122, 52, 0, 0, 0, 0,
]);

// First: the handlers are cached once loaded.
describe("loadDecompressHandlers", () => {
  it("loads again after a failed load", async () => {
    vi.mocked(loadZstdDecompress).mockRejectedValueOnce(new Error("chunk failed"));
    await expect(loadDecompressHandlers()).rejects.toThrow("chunk failed");
    await expect(loadDecompressHandlers()).resolves.toHaveProperty("zstd");
  });
});

describe("loadDecompressHandlers lz4", () => {
  it("decompresses a valid frame after a truncated one failed", async () => {
    const lz4 = (await loadDecompressHandlers()).lz4!;
    expect(() => lz4(FRAME.subarray(0, 24), BigInt(TEXT.length))).toThrow();
    expect(new TextDecoder().decode(lz4(FRAME, BigInt(TEXT.length)))).toBe(TEXT);
  });
});
