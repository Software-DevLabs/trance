declare module "pngjs" {
  export class PNG {
    constructor(options: { width: number; height: number });
    width: number;
    height: number;
    data: Uint8ClampedArray;
    static sync: {
      read(buffer: Buffer): PNG;
      write(png: PNG): Buffer;
    };
  }
}

declare module "jpeg-js" {
  export interface JpegImage {
    width: number;
    height: number;
    data: Uint8ClampedArray;
  }
  export function decode(
    buffer: Buffer,
    options?: { useTArray?: boolean; formatAsRGBA?: boolean; tolerantDecode?: boolean },
  ): JpegImage;
  export function encode(image: { data: Uint8ClampedArray; width: number; height: number }, quality?: number): { data: Buffer };
  const jpeg: { decode: typeof decode; encode: typeof encode };
  export default jpeg;
}

declare module "tesseract.js" {
  export interface TesseractWord {
    text: string;
    confidence: number;
    bbox: { x0: number; y0: number; x1: number; y1: number };
  }
  export interface TesseractResult {
    data: { text: string; words?: TesseractWord[] };
  }
  export function recognize(image: unknown, lang?: string): Promise<TesseractResult>;
  export function createWorker(
    ...args: unknown[]
  ): Promise<{ recognize(image: unknown): Promise<TesseractResult>; terminate(): Promise<unknown> }>;
}
