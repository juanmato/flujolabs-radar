// Tipos de lib.js para las pruebas en TypeScript.
export type ErrorKind = 'red' | 'cancelada' | 'tiempo' | 'bloqueada' | 'otro'
export type KeyAction = 'pegar' | 'copiar' | 'cortar' | 'deshacer' | 'rehacer' | 'guardar' | 'escritura'

export interface RawRequest {
  dominio: string
  metodo: string
  estado: number | null
  error: ErrorKind | null
  inicio: number
  fin: number
  fondo: boolean
}
export interface WireRequest {
  tipo: 'solicitud'
  dominio: string
  metodo: string
  estado: number | null
  error: ErrorKind | null
  duracionMs: number
  cantidad: number
  desde: string
  hasta: string
  fondo: boolean
}
export interface WireAction {
  tipo: 'accion'
  accion: KeyAction
  dominio: string
  cantidad: number
  desde: string
  hasta: string
}
export interface FieldDescriptor {
  tag?: string
  type?: string
  autocomplete?: string
  hidden?: boolean
  editable?: boolean
  hint?: string
}

export const WINDOW_MS: number
export const MAX_PER_POST: number
export const KEY_ACTIONS: KeyAction[]
export function hostOf(url: unknown): string | null
export function siteAllowed(host: unknown, sites: unknown): boolean
export function patternHost(pattern: unknown): string | null
export function originsFor(site: string): string[]
export function parsePairing(code: unknown): { port: number; token: string } | null
export function classifyError(error: unknown): ErrorKind
export function aggregate(requests: RawRequest[], windowMs?: number): WireRequest[]
export function cleanActionItems(items: unknown, dominio: string): WireAction[]
export function isProtectedField(d: FieldDescriptor | null | undefined): boolean
