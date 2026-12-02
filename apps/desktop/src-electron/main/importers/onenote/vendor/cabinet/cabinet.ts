/** Reads .onepkg Cabinet archives. Ported from OfficeIMO (MIT). */

import { OneNoteFormatError } from '../errors';
import { LzxDecoder } from './lzx';
import { inflateRawSync } from 'node:zlib';
import { type ByteData, byteAt, byteArray } from '../onestore/byte-data';

const COMPRESSION_NONE = 0x0000;
const COMPRESSION_MSZIP = 0x0001;
const COMPRESSION_LZX = 0x0003;
const COMPRESSION_MASK = 0x000f;
const FLAG_PREVIOUS_CABINET = 0x0001;
const FLAG_NEXT_CABINET = 0x0002;
const FLAG_RESERVE_PRESENT = 0x0004;
const UTF_NAME_ATTRIBUTE = 0x0080;

export interface CabinetLimits {
	maxExpandedBytes: number;
	maxEntryBytes: number;
	maxEntries: number;
}

export const DEFAULT_CABINET_LIMITS: CabinetLimits = {
	maxExpandedBytes: Number.MAX_SAFE_INTEGER,
	maxEntryBytes: Number.MAX_SAFE_INTEGER,
	maxEntries: 4096,
};

export interface FolderHeader {
	dataOffset: number;
	blockCount: number;
	compression: number;
}

export interface FileHeader {
	length: number;
	folderOffset: number;
	folderIndex: number;
	name: string;
}

function cabinetChecksum(data: ByteData, offset: number, count: number): number {
	let checksum = 0;
	const end = offset + count;

	while (offset <= end - 4) {
		checksum ^= byteAt(data, offset) | (byteAt(data, offset + 1) << 8) | (byteAt(data, offset + 2) << 16) | (byteAt(data, offset + 3) << 24);
		offset += 4;
	}

	let remainder = 0;
	while (offset < end) remainder = (remainder << 8) | byteAt(data, offset++);
	return (checksum ^ remainder) >>> 0;
}

function ensure(data: ByteData, offset: number, length: number, structure: string): void {
	if (offset < 0 || length < 0 || offset > data.length - length) {
		throw new OneNoteFormatError('ONENOTE_CAB_TRUNCATED', `The .onepkg archive ended inside ${structure}.`, offset);
	}
}

function readUInt16(data: ByteData, offset: number): number {
	ensure(data, offset, 2, 'integer');
	return byteAt(data, offset) | (byteAt(data, offset + 1) << 8);
}

function readUInt32(data: ByteData, offset: number): number {
	ensure(data, offset, 4, 'integer');
	return (byteAt(data, offset) | (byteAt(data, offset + 1) << 8) | (byteAt(data, offset + 2) << 16) | (byteAt(data, offset + 3) << 24)) >>> 0;
}

function readCString(data: ByteData, offset: number, utf8: boolean): { value: string, nextOffset: number } {
	let end = offset;
	while (end < data.length && byteAt(data, end) !== 0) { if (end - offset > 16384) throw new OneNoteFormatError('ONENOTE_CAB_STRING', 'A CAB filename exceeds its processing budget.'); end++; }
	if (end >= data.length) throw new OneNoteFormatError('ONENOTE_CAB_STRING', 'A CAB string is not null-terminated.', offset);

	const bytes = data.subarray(offset, end);
	const value = utf8
		? new TextDecoder().decode(byteArray(bytes))
		: String.fromCharCode(...bytes);

	return { value, nextOffset: end + 1 };
}

export function* cabinetFolderFrames(cabinet: ByteData, folder: FolderHeader, dataReserve: number, requiredBytes: number, checkpoint: () => void): Iterable<Uint8Array> {
  let offset = folder.dataOffset, produced = 0;
  const method = folder.compression & COMPRESSION_MASK;
  const decoder = method === COMPRESSION_LZX ? new LzxDecoder((folder.compression >> 8) & 0x1f) : undefined;
  let dictionary = new Uint8Array(0);
  if (![COMPRESSION_NONE, COMPRESSION_LZX, COMPRESSION_MSZIP].includes(method)) throw new OneNoteFormatError('ONENOTE_CAB_COMPRESSION', 'Unsupported CAB compression method.');
  for (let index = 0; index < folder.blockCount && produced < requiredBytes; index++) {
    checkpoint(); ensure(cabinet, offset, 8, 'CFDATA');
    const checksum = readUInt32(cabinet, offset), compressed = readUInt16(cabinet, offset + 4), expanded = readUInt16(cabinet, offset + 6), start = offset + 8 + dataReserve;
    ensure(cabinet, start, compressed, 'CFDATA payload');
    if (!expanded || expanded > 32768) throw new OneNoteFormatError('ONENOTE_CAB_FRAME', 'Invalid or continued CAB frame.');
    if (checksum && cabinetChecksum(cabinet, offset + 4, 4 + dataReserve + compressed) !== checksum) throw new OneNoteFormatError('ONENOTE_CAB_CHECKSUM', 'A CAB data block has an invalid checksum.', offset);
    const input = byteArray(cabinet.subarray(start, start + compressed));
    let output: Uint8Array;
    if (method === COMPRESSION_NONE) output = input;
    else if (decoder) output = decoder.decodeFrame(input, expanded);
    else {
      if (input[0] !== 0x43 || input[1] !== 0x4b) throw new OneNoteFormatError('ONENOTE_CAB_MSZIP', 'Invalid MSZIP frame signature.');
      output = inflateRawSync(input.subarray(2), { dictionary, maxOutputLength: 32768 });
      const combined = new Uint8Array(Math.min(32768, dictionary.length + output.length)), retained = combined.length - output.length;
      if (retained) combined.set(dictionary.subarray(dictionary.length - retained), 0);
      combined.set(output, retained); dictionary = combined;
    }
    if (output.length !== expanded) throw new OneNoteFormatError('ONENOTE_CAB_FRAME', 'CAB frame output does not match its declared size.');
    produced += output.length; offset = start + compressed;
    if (index + 1 === folder.blockCount) decoder?.finish();
    yield output;
  }
  if (produced < requiredBytes) throw new OneNoteFormatError('ONENOTE_CAB_ENTRY_RANGE', 'A CAB entry extends beyond its folder.');
}

export interface CabinetLayout {
	folders: FolderHeader[];
	files: FileHeader[];
	dataReserve: number;
}

export function readCabinetLayout(data: ByteData, limits: CabinetLimits): CabinetLayout {
	if (data.length < 36 || byteAt(data, 0) !== 0x4d || byteAt(data, 1) !== 0x53 || byteAt(data, 2) !== 0x43 || byteAt(data, 3) !== 0x46) {
		throw new OneNoteFormatError('ONENOTE_CAB_SIGNATURE', 'The .onepkg file is not a Microsoft Cabinet archive.');
	}

	const declaredSize = readUInt32(data, 8);
	const filesOffset = readUInt32(data, 16);
	const folderCount = readUInt16(data, 26);
	const fileCount = readUInt16(data, 28);
	const flags = readUInt16(data, 30);

	if (declaredSize > data.length || folderCount < 1 || fileCount > limits.maxEntries) {
		throw new OneNoteFormatError('ONENOTE_CAB_HEADER', 'The CAB header contains invalid sizes or entry counts.');
	}

	let offset = 36;
	let folderReserve = 0;
	let dataReserve = 0;

	if ((flags & FLAG_RESERVE_PRESENT) !== 0) {
		ensure(data, offset, 4, 'CAB reserve header');
		const headerReserve = readUInt16(data, offset);
		folderReserve = byteAt(data, offset + 2);
		dataReserve = byteAt(data, offset + 3);
		offset += 4 + headerReserve;
		ensure(data, offset, 0, 'CAB reserve header');
	}
	if ((flags & FLAG_PREVIOUS_CABINET) !== 0) {
		offset = readCString(data, offset, false).nextOffset;
		offset = readCString(data, offset, false).nextOffset;
	}
	if ((flags & FLAG_NEXT_CABINET) !== 0) {
		offset = readCString(data, offset, false).nextOffset;
		offset = readCString(data, offset, false).nextOffset;
	}

	const folders: FolderHeader[] = [];
	for (let index = 0; index < folderCount; index++) {
		ensure(data, offset, 8, 'CFFOLDER');
		folders.push({
			dataOffset: readUInt32(data, offset),
			blockCount: readUInt16(data, offset + 4),
			compression: readUInt16(data, offset + 6),
		});
		offset += 8 + folderReserve;
	}

	offset = filesOffset;
	const files: FileHeader[] = [];
	for (let index = 0; index < fileCount; index++) {
		ensure(data, offset, 16, 'CFFILE');
		const length = readUInt32(data, offset);
		const folderOffset = readUInt32(data, offset + 4);
		const folderIndex = readUInt16(data, offset + 8);
		const attributes = readUInt16(data, offset + 14);
		const { value: name, nextOffset } = readCString(data, offset + 16, (attributes & UTF_NAME_ATTRIBUTE) !== 0);

		if (length > limits.maxEntryBytes) {
			throw new OneNoteFormatError('ONENOTE_CAB_ENTRY_LIMIT', 'A .onepkg entry exceeds the configured size limit.');
		}

		files.push({ length, folderOffset, folderIndex, name });
		offset = nextOffset;
	}

	return { folders, files, dataReserve };
}

