import { useState } from 'react'
import type { CollabState } from '@shared/types'
import { Button, Card, Field } from '../ui'
import type { Act } from './CollabApp'

export function Consent({ act, onSwitchMode }: { state: CollabState; act: Act; onSwitchMode: () => void }) {
  const [alias, setAlias] = useState('')
  const [ok, setOk] = useState(false)
  const [busy, setBusy] = useState(false)
  const accept = async (): Promise<void> => {
    setBusy(true)
    await act(() => window.radar.collab.acceptConsent(alias.trim()))
    setBusy(false)
  }
  return (
    <div className="main">
      <div className="page" style={{ maxWidth: 900 }}>
        <div className="page-header">
          <div className="titles">
            <h1>Antes de empezar</h1>
            <p className="muted">Te vamos a pedir que registres cómo hacés una tarea. Acá te contamos, sin vueltas, qué se guarda y qué no. Leelo con calma.</p>
          </div>
          <Button variant="ghost" data-testid="collab-consent-back" onClick={onSwitchMode}>Volver</Button>
        </div>
        <div className="two-col">
          <Card className="yes" title="Qué se registra">
            <ul className="plain">
              <li>El nombre de la aplicación que tenés adelante.</li>
              <li>En qué horario la usaste: la hora en que empieza y termina cada tramo, y cuántos segundos estuviste activo.</li>
              <li>Cuántas veces cambió el portapapeles en cada tramo (cuando copiás algo). Solo la cantidad.</li>
              <li>El proceso y el caso que indiques, y los pasos y las notas que marques, con su horario.</li>
              <li>Solo si lo activás en una grabación: de los libros de Excel que elijas, el nombre del archivo, el nombre de cada hoja y qué celdas cambiaron entre dos guardados (por ejemplo «B7, modificación»), con la hora.</li>
              <li>Solo si lo activás al empezar una grabación: archivos que cambian en carpetas que elijas (alias de la carpeta y ruta dentro de ella), programas de tu lista que se abren o cierran, imágenes de una ventana que elijas cuando vos las pedís, y en sitios elegidos con la extensión del navegador, acciones (pegar, guardar, deshacer, cantidad de ediciones) y solicitudes (dominio, método, estado, duración).</li>
              <li>El nombre con el que elijas figurar (tu alias) y tu sistema operativo (Windows, macOS o Linux).</li>
            </ul>
          </Card>
          <Card className="no" title="Qué NO se registra">
            <ul className="plain">
              <li>Lo que escribís.</li>
              <li>El contenido de las ventanas.</li>
              <li>Los títulos de ventanas o páginas.</li>
              <li>Capturas de pantalla que no pediste, ni de otras ventanas que no elegiste.</li>
              <li>Contraseñas, direcciones completas de páginas, ni el contenido de archivos o solicitudes.</li>
              <li>Lo que copiás.</li>
              <li>Los valores y las fórmulas de tus planillas, ni la carpeta donde están.</li>
            </ul>
          </Card>
        </div>
        <Card title="Vos tenés el control" className="" >
          <ul className="plain">
            <li>Solo se graba cuando apretás Grabar.</li>
            <li>Podés pausar cuando quieras.</li>
            <li>Podés ver y borrar todo lo que se guardó.</li>
            <li>Nada sale de tu computadora hasta que vos exportás un archivo y lo mandás. Ese archivo lleva todo lo de la lista “Qué se registra”.</li>
          </ul>
        </Card>
        <Card title="Quién ve qué">
          <ul className="plain">
            <li>La agencia que hace el análisis ve cada grabación con tu alias: qué aplicaciones usaste, en qué horarios, tus pasos y tus notas, y las celdas que cambiaron si mediste planillas, y la evidencia adicional que hayas activado y no excluido (incluidas las imágenes).</li>
            <li>El informe que recibe la empresa es por proceso y no identifica personas.</li>
            <li>Ese informe puede citar tus notas tal como las escribiste: no pongas en ellas nombres ni datos personales.</li>
          </ul>
        </Card>
        <Card>
          <div className="col">
            <Field label="¿Cómo querés figurar? (opcional)" hint="Si lo dejás vacío, usamos un nombre anónimo. La agencia ve este nombre junto a tus grabaciones: si no querés que sepan quién sos, no pongas tu nombre real.">
              <input className="input" data-testid="collab-alias-input" value={alias} onChange={(e) => setAlias(e.target.value)} placeholder="Por ejemplo: Persona 3" maxLength={60} />
            </Field>
            <label className="check">
              <input type="checkbox" data-testid="collab-consent-check" checked={ok} onChange={(e) => setOk(e.target.checked)} />
              <span>Entendí y acepto registrar mi actividad en estos términos</span>
            </label>
            <div><Button variant="primary" size="lg" data-testid="collab-consent-accept" disabled={!ok} busy={busy} onClick={() => void accept()}>Aceptar y continuar</Button></div>
          </div>
        </Card>
      </div>
    </div>
  )
}
