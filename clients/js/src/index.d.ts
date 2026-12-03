export type DocumentType = 'ktp' | 'ic' | 'passport' | 'struk' | 'landing_page';

export interface LandingPageContacts {
  emails: string[];
  phones: string[];
  urls: string[];
}

export interface LandingPageMeta {
  totalLines: number;
  estimatedSections: number;
}

export interface LandingPageFields {
  headlines: string[];
  ctas: string[];
  pricing: string[];
  contacts: LandingPageContacts;
  features: string[];
  faqs: string[];
  testimonials: string[];
  meta: LandingPageMeta;
  [key: string]: any;
}

export interface KtpFields {
  provinsi?: string;
  kabupatenKota?: string;
  nik?: string;
  nama?: string;
  tempatLahir?: string;
  /** Format DD-MM-YYYY */
  tanggalLahir?: string;
  tempatTglLahir?: string;
  jenisKelamin?: 'LAKI-LAKI' | 'PEREMPUAN';
  /** `-` when the card has no blood type */
  golDarah?: 'A' | 'B' | 'AB' | 'O' | '-';
  alamat?: string;
  /** Format 000/000 */
  rtRw?: string;
  kelDesa?: string;
  kecamatan?: string;
  agama?: string;
  statusPerkawinan?: string;
  pekerjaan?: string;
  kewarganegaraan?: string;
  berlakuHingga?: string;
  /** Fields that were not readable from the image and were derived from the NIK (e.g. `tanggalLahir`, `jenisKelamin`). */
  inferredFromNik?: string[];
  [key: string]: any;
}

export interface MyKadIcFields {
  icNumber?: string;
  jantina?: 'LELAKI' | 'PEREMPUAN';
  /** Derived from the IC number, format DD-MM-YYYY */
  tarikhLahir?: string;
  /** Derived from the IC number's place-of-birth code (state only) */
  tempatLahir?: string;
  warganegara?: string;
  agama?: string;
  nama?: string;
  alamat?: string;
  poskod?: string;
  negeri?: string;
  [key: string]: any;
}

export interface PassportFields {
  countryCode?: string;
  surname?: string;
  givenNames?: string;
  fullName?: string;
  passportNumber?: string;
  /** 3-letter code from the MRZ, e.g. `IDN` */
  nationality?: string;
  /** Country name from the visual zone, e.g. `INDONESIA` */
  nationalityName?: string;
  /** ISO format YYYY-MM-DD */
  dateOfBirth?: string;
  placeOfBirth?: string;
  sex?: 'M' | 'F' | 'X';
  /** ISO format YYYY-MM-DD */
  dateOfIssue?: string;
  /** ISO format YYYY-MM-DD */
  expiryDate?: string;
  issuingOffice?: string;
  /** Indonesian passports only */
  nik?: string;
  /** True when the MRZ passport-number, birth-date and expiry check digits all pass */
  mrzValid?: boolean;
  [key: string]: any;
}

export interface StrukItem {
  name: string;
  /** Line total as a plain number string, e.g. "18000" or "12.50" */
  price: string;
  quantity?: number;
}

export interface StrukFields {
  merchant?: string;
  /** Date as printed, e.g. "18/08/2026" */
  date?: string;
  /** Normalised ISO date YYYY-MM-DD */
  dateIso?: string;
  /** HH:MM */
  time?: string;
  items?: StrukItem[];
  subtotal?: string;
  discount?: string;
  tax?: string;
  total?: string;
  paid?: string;
  change?: string;
  paymentMethod?: 'CASH' | 'DEBIT' | 'CREDIT' | 'QRIS' | 'EWALLET';
  [key: string]: any;
}

export interface OcrResult<T = Record<string, any>> {
  text: string;
  confidence: number;
  type?: DocumentType;
  fields?: T;
}

/**
 * Omit `baseUrl` and `apiKey` to run OCR locally in your own Node process (no server needed).
 * Provide both to use a hosted OCR Service.
 */
export interface OcrClientOptions {
  /** URL of a hosted OCR Service. Omit to run OCR locally. */
  baseUrl?: string;
  /** API key of the hosted service. Required together with `baseUrl`. */
  apiKey?: string;
  /** Custom fetch implementation (remote mode only). */
  fetch?: typeof fetch;
}

/** Anything `scan()` accepts. A file path (string) is only supported in local mode. */
export type ScanInput = Blob | File | Uint8Array | ArrayBuffer | string;

export interface ScanOptions {
  type?: DocumentType;
  filename?: string;
}

export interface BulkScanOptions extends ScanOptions {
  concurrency?: number;
}

export declare class OcrError extends Error {
  statusCode: number;
  responseBody?: any;
  constructor(message: string, statusCode: number, responseBody?: any);
}

export declare class OcrClient {
  /** `'local'` when OCR runs in this process, `'remote'` when it calls a hosted service. */
  readonly mode: 'local' | 'remote';
  constructor(options?: OcrClientOptions);
  health(): Promise<{ status: string; mode?: 'local' }>;
  /** Free the OCR workers started in local mode so the process can exit. No-op in remote mode. */
  close(): Promise<void>;
  scan<T = Record<string, any>>(
    file: ScanInput,
    options?: ScanOptions
  ): Promise<OcrResult<T>>;
  scanBulk<T = Record<string, any>>(
    files: ScanInput[],
    options?: BulkScanOptions
  ): Promise<Array<OcrResult<T> & { error?: string; statusCode?: number }>>;
}
