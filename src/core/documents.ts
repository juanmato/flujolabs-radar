// Lectura de entrevistas y documentos (.txt .md .docx .pdf) a texto plano.
import { readFileSync } from 'node:fs'
import { basename, extname } from 'node:path'
import { decodeText } from './importLog'

export async function readDocument(filePath: string): Promise<{ name: string; text: string }> {
  const name = basename(filePath)
  const ext = extname(filePath).toLowerCase()
  let buf: Buffer
  try {
    buf = readFileSync(filePath)
  } catch {
    throw new Error(`No se pudo leer el archivo ${name}.`)
  }
  let text: string
  if (ext === '.txt' || ext === '.md' || ext === '.markdown') {
    text = decodeText(buf)
  } else if (ext === '.docx') {
    try {
      const mammoth = (await import('mammoth')).default ?? (await import('mammoth'))
      text = (await mammoth.extractRawText({ buffer: buf })).value
    } catch {
      throw new Error(`No se pudo leer el documento de Word ${name}. Revisá que sea un .docx válido.`)
    }
  } else if (ext === '.pdf') {
    try {
      const { extractText } = await import('unpdf')
      text = (await extractText(new Uint8Array(buf), { mergePages: true })).text
    } catch {
      throw new Error(`No se pudo leer el PDF ${name}. Puede estar dañado o protegido con contraseña.`)
    }
  } else if (ext === '.doc') {
    throw new Error('Los archivos .doc (Word viejo) no se pueden leer. Abrilo en Word y guardalo como .docx o .pdf.')
  } else {
    throw new Error('Formato no soportado. Elegí un archivo .txt, .md, .docx o .pdf.')
  }
  text = text.replace(/\r\n/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  if (!text) {
    throw new Error(
      ext === '.pdf'
        ? `El PDF ${name} no tiene texto seleccionable (parece escaneado). Pasalo por un OCR o copiá el texto a mano.`
        : `El archivo ${name} está vacío.`
    )
  }
  return { name, text }
}
