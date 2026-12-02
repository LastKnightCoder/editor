import { type ByteData, byteAt } from "./byte-data";
/** Little-endian MS-ONESTORE reads; unsafe 64-bit integers are rejected. */

import { OneNoteFormatError } from '../errors';

export function ensureRange(data: ByteData, offset: number, length: number): void {
	if (offset < 0 || length < 0 || offset > data.length - length) {
		throw new OneNoteFormatError(
			'ONENOTE_TRUNCATED_STRUCTURE',
			'The OneNote file ended before a required structure could be read.',
			offset);
	}
}

export function readUInt16(data: ByteData, offset: number): number {
	ensureRange(data, offset, 2);
	return byteAt(data, offset) | (byteAt(data, offset + 1) << 8);
}

export function readUInt32(data: ByteData, offset: number): number {
	ensureRange(data, offset, 4);
	return (byteAt(data, offset) | (byteAt(data, offset + 1) << 8) | (byteAt(data, offset + 2) << 16) | (byteAt(data, offset + 3) << 24)) >>> 0;
}

export function readUInt64(data: ByteData, offset: number): number {
	const low = readUInt32(data, offset);
	const high = readUInt32(data, offset + 4);

	if (high > 0x1fffff) {
		throw new OneNoteFormatError('ONENOTE_OFFSET_RANGE', 'A OneNote file offset exceeds the supported range.', offset);
	}

	return high * 0x100000000 + low;
}

export function isAllOnes(data: ByteData, offset: number, length: number): boolean {
	ensureRange(data, offset, length);
	for (let index = 0; index < length; index++) {
		if (byteAt(data, offset + index) !== 0xff) return false;
	}
	return true;
}

export function readUnsigned(data: ByteData, offset: number, length: number): number {
	ensureRange(data, offset, length);

	let value = 0;
	for (let index = length - 1; index >= 0; index--) {
		if (value > Number.MAX_SAFE_INTEGER / 256) {
			throw new OneNoteFormatError('ONENOTE_OFFSET_RANGE', 'A OneNote file offset exceeds the supported range.', offset);
		}
		value = value * 256 + byteAt(data, offset + index);
	}

	return value;
}

export function bytesEqual(data: ByteData, offset: number, expected: readonly number[]): boolean {
	ensureRange(data, offset, expected.length);
	for (let index = 0; index < expected.length; index++) {
		if (byteAt(data, offset + index) !== expected[index]) return false;
	}
	return true;
}

/** Reads the mixed-endian GUID layout used by .NET. */
export function readGuid(data: ByteData, offset: number): string {
	ensureRange(data, offset, 16);

	const hex = (index: number) => byteAt(data, offset + index).toString(16).padStart(2, '0');
	return [
		hex(3) + hex(2) + hex(1) + hex(0),
		hex(5) + hex(4),
		hex(7) + hex(6),
		hex(8) + hex(9),
		hex(10) + hex(11) + hex(12) + hex(13) + hex(14) + hex(15),
	].join('-');
}

export const EMPTY_GUID = '00000000-0000-0000-0000-000000000000';

export interface FileChunkReference {
	offset: number;
	length: number;
	isNil: boolean;
}

export function readFileChunkReference64x32(data: ByteData, offset: number): FileChunkReference {
	const length = readUInt32(data, offset + 8);

	if (isAllOnes(data, offset, 8) && length === 0) {
		return { offset: 0, length: 0, isNil: true };
	}

	return { offset: readUInt64(data, offset), length, isNil: false };
}

export function isZeroReference(reference: FileChunkReference): boolean {
	return !reference.isNil && reference.offset === 0 && reference.length === 0;
}
