// Componentes base de la interfaz. Usar estos y las clases de styles.css; no agregar librerías de UI.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'

type BtnProps = React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'default' | 'primary' | 'danger' | 'ghost'; size?: 'sm' | 'md' | 'lg'; busy?: boolean }
export function Button({ variant = 'default', size = 'md', busy, className = '', children, disabled, ...rest }: BtnProps) {
  const cls = ['btn', variant !== 'default' ? variant : '', size !== 'md' ? size : '', className].filter(Boolean).join(' ')
  return <button className={cls} disabled={disabled || busy} {...rest}>{busy && <span className="spinner" />}{children}</button>
}

export function Card({ title, actions, children, flush, className = '' }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; flush?: boolean; className?: string }) {
  return (
    <section className={`card ${flush ? 'flush' : ''} ${className}`}>
      {(title || actions) && <div className="card-title" style={flush ? { padding: '14px 16px 0' } : undefined}><h2>{title}</h2>{actions}</div>}
      {children}
    </section>
  )
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return <div className="card stat"><div className="label">{label}</div><div className="value">{value}</div>{hint && <div className="hint">{hint}</div>}</div>
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return <label className="field"><span className="label">{label}</span>{children}{hint && <span className="hint">{hint}</span>}</label>
}

export function Badge({ tone = 'neutral', children }: { tone?: 'neutral' | 'ok' | 'warn' | 'bad' | 'info' | 'accent'; children: ReactNode }) {
  return <span className={`badge ${tone === 'neutral' ? '' : tone}`}>{children}</span>
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: ReactNode }[]; value: T; onChange: (id: T) => void }) {
  return <div className="tabs" role="tablist">{tabs.map((t) => <button key={t.id} role="tab" aria-selected={t.id === value} className={`tab ${t.id === value ? 'active' : ''}`} onClick={() => onChange(t.id)}>{t.label}</button>)}</div>
}

/** Escala 1 a 5 con etiquetas en los extremos. */
export function Scale({ value, onChange, low, high }: { value: number; onChange: (v: number) => void; low: string; high: string }) {
  return (
    <div>
      <div className="scale">{[1, 2, 3, 4, 5].map((n) => <button type="button" key={n} className={n === value ? 'on' : ''} onClick={() => onChange(n)}>{n}</button>)}</div>
      <div className="scale-ends"><span>{low}</span><span>{high}</span></div>
    </div>
  )
}

// Modales abiertos, del más viejo al más nuevo: Escape cierra solo el de arriba (por ejemplo, una confirmación
// abierta encima de otro modal), no todos a la vez.
const modalStack: object[] = []
/** Suma un modal arriba de la pila. */
export function pushModal(stack: object[], token: object): void { stack.push(token) }
/** Saca un modal de la pila, esté arriba o no (puede cerrarse uno de abajo). */
export function removeModal(stack: object[], token: object): void { const i = stack.lastIndexOf(token); if (i >= 0) stack.splice(i, 1) }
/** ¿Es el modal de más arriba (el único que responde a Escape)? */
export function isTopModal(stack: readonly object[], token: object): boolean { return stack.length > 0 && stack[stack.length - 1] === token }

/**
 * Ventana modal. Escape o un clic en el fondo llaman a `onClose`; con `closeOnBackdrop={false}` el clic en el
 * fondo no hace nada (para modales donde cerrar por error pierde lo escrito).
 */
export function Modal({ title, children, footer, onClose, wide, closeOnBackdrop = true }: { title: ReactNode; children: ReactNode; footer?: ReactNode; onClose: () => void; wide?: boolean; closeOnBackdrop?: boolean }) {
  const [token] = useState(() => ({}))
  useEffect(() => {
    pushModal(modalStack, token)
    return () => removeModal(modalStack, token)
  }, [token])
  useEffect(() => {
    const h = (e: KeyboardEvent): void => { if (e.key === 'Escape' && isTopModal(modalStack, token)) onClose() }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [onClose, token])
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (closeOnBackdrop && e.target === e.currentTarget) onClose() }}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true">
        <div className="modal-head"><h2>{title}</h2></div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  )
}

export function Empty({ title, children, actions }: { title: string; children?: ReactNode; actions?: ReactNode }) {
  return <div className="empty"><h2>{title}</h2>{children && <div>{children}</div>}{actions && <div className="actions">{actions}</div>}</div>
}

export function Callout({ tone = 'info', children }: { tone?: 'info' | 'warn' | 'ok' | 'bad'; children: ReactNode }) {
  return <div className={`callout ${tone === 'info' ? '' : tone}`}>{children}</div>
}

export function Spinner({ label }: { label?: string }) {
  return <div className="row muted" style={{ padding: 24 }}><span className="spinner" />{label ?? 'Cargando…'}</div>
}

// ---------- Avisos (toasts) y confirmaciones ----------
interface Ui {
  toast(message: string, kind?: 'info' | 'error'): void
  /** Muestra el error de una promesa rechazada como aviso. */
  fail(error: unknown): void
  confirm(opts: { title: string; message: ReactNode; confirmLabel?: string; danger?: boolean }): Promise<boolean>
}
const UiCtx = createContext<Ui | null>(null)
export function useUi(): Ui {
  const u = useContext(UiCtx)
  if (!u) throw new Error('UiProvider faltante')
  return u
}

/** Limpia el prefijo que agrega Electron a los errores de IPC. */
export function errorMessage(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e)
  return m.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

export function UiProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<{ id: number; message: string; kind: 'info' | 'error' }[]>([])
  const [ask, setAsk] = useState<{ title: string; message: ReactNode; confirmLabel?: string; danger?: boolean; resolve: (v: boolean) => void } | null>(null)
  const seq = useRef(0)
  const toast = useCallback((message: string, kind: 'info' | 'error' = 'info') => {
    const id = ++seq.current
    setToasts((t) => [...t, { id, message, kind }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 7000 : 3500)
  }, [])
  const fail = useCallback((e: unknown) => toast(errorMessage(e), 'error'), [toast])
  const confirm = useCallback((opts: { title: string; message: ReactNode; confirmLabel?: string; danger?: boolean }) => new Promise<boolean>((resolve) => setAsk({ ...opts, resolve })), [])
  const close = (v: boolean): void => { ask?.resolve(v); setAsk(null) }
  return (
    <UiCtx.Provider value={{ toast, fail, confirm }}>
      {children}
      {ask && (
        <Modal title={ask.title} onClose={() => close(false)} footer={<><Button onClick={() => close(false)}>Cancelar</Button><Button variant={ask.danger ? 'danger' : 'primary'} onClick={() => close(true)}>{ask.confirmLabel ?? 'Confirmar'}</Button></>}>
          <div>{ask.message}</div>
        </Modal>
      )}
      <div className="toasts" aria-live="polite">{toasts.map((t) => <div key={t.id} className={`toast ${t.kind === 'error' ? 'error' : ''}`}>{t.message}</div>)}</div>
    </UiCtx.Provider>
  )
}

/** Carga datos asíncronos y permite recargar. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): { data: T | undefined; loading: boolean; error: string | null; reload: () => void } {
  const [state, setState] = useState<{ data: T | undefined; loading: boolean; error: string | null }>({ data: undefined, loading: true, error: null })
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let alive = true
    setState((s) => ({ ...s, loading: true, error: null }))
    fn().then((data) => { if (alive) setState({ data, loading: false, error: null }) }, (e) => { if (alive) setState({ data: undefined, loading: false, error: errorMessage(e) }) })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick])
  return { ...state, reload: () => setTick((t) => t + 1) }
}

// ---------- Formato ----------
const nf0 = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 })
const nf1 = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 1 })
export const fmt = {
  int: (n: number | null | undefined): string => (n == null ? '—' : nf0.format(n)),
  dec: (n: number | null | undefined): string => (n == null ? '—' : nf1.format(n)),
  pct: (n: number | null | undefined): string => (n == null ? '—' : `${nf0.format(n * 100)}%`),
  money: (n: number | null | undefined, currency: string): string => {
    if (n == null) return '—'
    try { return new Intl.NumberFormat('es-AR', { style: 'currency', currency, maximumFractionDigits: 0 }).format(n) } catch { return `${currency} ${nf0.format(n)}` }
  },
  hours: (n: number | null | undefined): string => (n == null ? '—' : `${nf0.format(n)} h`),
  minutes: (n: number | null | undefined): string => (n == null ? '—' : `${nf1.format(n)} min`),
  date: (iso: string): string => new Date(iso).toLocaleDateString('es-AR', { day: '2-digit', month: 'short', year: 'numeric' }),
  dateTime: (iso: string): string => new Date(iso).toLocaleString('es-AR', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }),
  duration: (seconds: number): string => {
    const s = Math.max(0, Math.round(seconds)); const h = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const r = s % 60
    return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`
  }
}
