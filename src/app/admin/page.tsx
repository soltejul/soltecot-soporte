'use client'

import { useState, useRef, useEffect, useMemo } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import useSWR from 'swr'

import ModalBloqueos from '../../components/ModalBloqueos'
import ModalTicket from '../../components/ModalTicket'
import ModalCatalogo from '../../components/ModalCatalogo'
import ChatPanel from '../../components/ChatPanel'

const fetcher = (url: string) => fetch(url).then(res => res.json())

const MESES_MAP: Record<string, number> = {
    enero: 0, febrero: 1, marzo: 2, abril: 3, mayo: 4, junio: 5,
    julio: 6, agosto: 7, septiembre: 8, octubre: 9, noviembre: 10, diciembre: 11
}

// 🖼️ COMPRESOR AUTOMÁTICO DE IMÁGENES PARA RESPETAR EL LÍMITE DE VERCEL (4.5 MB)
async function comprimirImagen(file: File, maxWidth = 1920, quality = 0.8): Promise<File> {
    if (!file.type.startsWith('image/') || file.size < 2 * 1024 * 1024) {
        return file
    }

    return new Promise((resolve) => {
        const img = new Image()
        const reader = new FileReader()

        reader.onerror = () => resolve(file)
        img.onerror = () => resolve(file)

        reader.onload = (e) => {
            img.src = e.target?.result as string
        }

        img.onload = () => {
            let width = img.width
            let height = img.height

            if (width > maxWidth) {
                height = Math.round((height * maxWidth) / width)
                width = maxWidth
            }

            const canvas = document.createElement('canvas')
            canvas.width = width
            canvas.height = height

            const ctx = canvas.getContext('2d')
            ctx?.drawImage(img, 0, 0, width, height)

            canvas.toBlob((blob) => {
                if (blob) {
                    const archivoComprimido = new File([blob], file.name.replace(/\.[^/.]+$/, '') + '.jpg', {
                        type: 'image/jpeg',
                        lastModified: Date.now()
                    })
                    resolve(archivoComprimido)
                } else {
                    resolve(file)
                }
            }, 'image/jpeg', quality)
        }

        reader.readAsDataURL(file)
    })
}

// 🧠 PARSER DE FECHAS INDIVIDUALES Y VERBALES
function parseFechaInteligente(raw: string | null | undefined): { formateada: string | null; timestamp: number | null } {
    if (!raw) return { formateada: null, timestamp: null }
    const text = raw.trim()

    // 1. Detección de Formato ISO (ej. 2026-10-02T19:00:00)
    const isoMatch = text.match(/\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}(:\d{2})?/)
    if (isoMatch) {
        const isoStr = isoMatch[0].replace(' ', 'T')
        const d = new Date(isoStr)
        if (!isNaN(d.getTime())) {
            const datePart = d.toLocaleDateString('es-MX', {
                weekday: 'short', day: '2-digit', month: 'short', timeZone: 'America/Mexico_City'
            })
            const timePart = d.toLocaleTimeString('es-MX', {
                hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'America/Mexico_City'
            })
            return {
                formateada: `${datePart} | ${timePart}`.replace(/\./g, '').toUpperCase(),
                timestamp: d.getTime()
            }
        }
    }

    // 2. Detección de Fecha Verbal en Español (ej. "viernes, 2 de octubre 07:00 p.m.")
    const esMatch = text.match(/(?:(lunes|martes|miércoles|miercoles|jueves|viernes|sábado|sabado|domingo),?\s*)?(\d{1,2})\s*de\s*(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)(?:\s*(?:a\s*las?|a)?\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?)?/i)

    if (esMatch) {
        const diaNum = parseInt(esMatch[2], 10)
        const mesNombre = esMatch[3].toLowerCase()
        const mesIndex = MESES_MAP[mesNombre]

        if (mesIndex !== undefined) {
            let hora = 12
            let min = 0

            if (esMatch[4]) {
                hora = parseInt(esMatch[4], 10)
                if (esMatch[5]) min = parseInt(esMatch[5], 10)
                const ampm = esMatch[6]?.toLowerCase()
                if (ampm && (ampm.includes('pm') || ampm.includes('p.m.')) && hora < 12) {
                    hora += 12
                } else if (ampm && (ampm.includes('am') || ampm.includes('a.m.')) && hora === 12) {
                    hora = 0
                }
            }

            const currentYear = new Date().getFullYear()
            const d = new Date(currentYear, mesIndex, diaNum, hora, min)
            if (!isNaN(d.getTime())) {
                const datePart = d.toLocaleDateString('es-MX', {
                    weekday: 'short', day: '2-digit', month: 'short'
                })
                const timePart = d.toLocaleTimeString('es-MX', {
                    hour: '2-digit', minute: '2-digit', hour12: true
                })
                return {
                    formateada: `${datePart} | ${timePart}`.replace(/\./g, '').toUpperCase(),
                    timestamp: d.getTime()
                }
            }
        }
    }

    return { formateada: null, timestamp: null }
}

// 🧠 EXTRACTOR AVANZADO MULTILÍNEA PARA PLANTILLAS Y MENSAJES DE WHATSAPP
function parseTextoCita(texto: string): { formateada: string | null; timestamp: number | null } {
    if (!texto) return { formateada: null, timestamp: null }

    // A. Plantilla Oficial Soltecot: 📅 *Fecha:* ... \n ⏰ *Hora:* ...
    const matchFechaLine = texto.match(/📅\s*\*?Fecha:\*?\s*([^\n\r]+)/i)
    const matchHoraLine = texto.match(/⏰\s*\*?Hora:\*?\s*([^\n\r]+)/i)

    if (matchFechaLine) {
        const fechaClean = matchFechaLine[1].replace(/\*/g, '').trim()
        const horaClean = matchHoraLine ? matchHoraLine[1].replace(/\*/g, '').trim() : ''
        const combinada = `${fechaClean} ${horaClean}`.trim()

        const resCombinado = parseFechaInteligente(combinada)
        if (resCombinado.formateada) return resCombinado
    }

    // B. Etiqueta Interna del Bot: __AGENDAR_VISITA__: ...
    const matchAgendarTag = texto.match(/__AGENDAR_(VISITA|RECOLECCION)__:\s*([^\n\r]+)/i)
    if (matchAgendarTag && matchAgendarTag[2]) {
        const resTag = parseFechaInteligente(matchAgendarTag[2].trim())
        if (resTag.formateada) return resTag
    }

    // C. Confirmación Conversacional: "**Viernes 2 de octubre** entre las **7:00 PM y 9:00 PM**"
    const matchFraseRango = texto.match(/(?:el|para el)\s*\*?\*?(lunes|martes|miércoles|miercoles|jueves|viernes|sábado|sabado|domingo)?\s*(\d{1,2})\s*de\s*(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)\*?\*?\s*(?:entre las|a las)?\s*\*?\*?(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?/i)
    if (matchFraseRango) {
        const diaNum = parseInt(matchFraseRango[2], 10)
        const mesNombre = matchFraseRango[3].toLowerCase()
        const mesIndex = MESES_MAP[mesNombre]
        if (mesIndex !== undefined) {
            let hora = 12
            let min = 0
            if (matchFraseRango[4]) {
                hora = parseInt(matchFraseRango[4], 10)
                if (matchFraseRango[5]) min = parseInt(matchFraseRango[5], 10)
                const ampm = matchFraseRango[6]?.toLowerCase()
                if (ampm && (ampm.includes('pm') || ampm.includes('p.m.')) && hora < 12) {
                    hora += 12
                } else if (ampm && (ampm.includes('am') || ampm.includes('a.m.')) && hora === 12) {
                    hora = 0
                }
            }
            const currentYear = new Date().getFullYear()
            const d = new Date(currentYear, mesIndex, diaNum, hora, min)
            if (!isNaN(d.getTime())) {
                const datePart = d.toLocaleDateString('es-MX', {
                    weekday: 'short', day: '2-digit', month: 'short'
                })
                const timePart = d.toLocaleTimeString('es-MX', {
                    hour: '2-digit', minute: '2-digit', hour12: true
                })
                return {
                    formateada: `${datePart} | ${timePart}`.replace(/\./g, '').toUpperCase(),
                    timestamp: d.getTime()
                }
            }
        }
    }

    return parseFechaInteligente(texto)
}

export default function AdminDashboard() {
    const router = useRouter()

    // --------------------------------------------------------
    // 🧠 ESTADOS GLOBALES DE LA INTERFAZ & CHATS VISTOS
    // --------------------------------------------------------
    const [busqueda, setBusqueda] = useState('')
    const [filtroPestana, setFiltroPestana] = useState<'todos' | 'citas' | 'taller' | 'envios' | 'leads' | 'historial'>('citas')
    const [modalInactividadAbierto, setModalInactividadAbierto] = useState(false)
    const [modalGamepadAbierto, setModalGamepadAbierto] = useState(false)
    const [modalFinanzasAbierto, setModalFinanzasAbierto] = useState(false)
    const [modalCatalogoAbierto, setModalCatalogoAbierto] = useState(false)
    const [ticketDetalle, setTicketDetalle] = useState<any>(null)
    const [mostrarModalPresupuesto, setMostrarModalPresupuesto] = useState(false)
    const [soloNoLeidos, setSoloNoLeidos] = useState(false)

    // Selección masiva para purga de leads
    const [seleccionados, setSeleccionados] = useState<string[]>([])
    const [purgandoLote, setPurgandoLote] = useState(false)

    // Reporte rápido Gamepad Tester
    const [fallaRapida, setFallaRapida] = useState({
        stickIzq: false,
        stickDer: false,
        gatillos: false,
        botones: false
    })

    // Estados del Chat / Drawer Activo
    const [telefonoRescate, setTelefonoRescate] = useState('')
    const [mensajeRescate, setMensajeRescate] = useState('')
    const [archivoAdjunto, setArchivoAdjunto] = useState<File | null>(null)
    const [enviandoRescate, setEnviandoRescate] = useState(false)
    const [costoReparacion, setCostoReparacion] = useState('')
    const [notasDiagnostico, setNotasDiagnostico] = useState('')

    // --------------------------------------------------------
    // 🚀 SWR: FETCHING INTELIGENTE Y POLLING
    // --------------------------------------------------------
    const {
        data: ticketsBrutos = [],
        mutate: reloadTickets
    } = useSWR('/api/tickets', fetcher, {
        refreshInterval: 10000,
        revalidateOnFocus: true
    })

    const {
        data: conversacionesData,
        mutate: reloadConversaciones
    } = useSWR('/api/admin/mensajes', fetcher, {
        refreshInterval: 10000
    })
    const conversaciones = conversacionesData?.conversaciones || []

    const {
        data: chatActivoData,
        mutate: reloadChatDirecto,
        isLoading: cargandoHistorial
    } = useSWR(
        telefonoRescate.length >= 10 ? `/api/admin/mensajes?telefono=${telefonoRescate.replace(/[^0-9]/g, '')}` : null,
        fetcher,
        { refreshInterval: 5000 }
    )

    const historialDirecto = chatActivoData?.comparableMensajes || chatActivoData?.mensajes || []
    const [estadoBotOptimista, setEstadoBotOptimista] = useState<boolean | null>(null)

    // 👁️ REGISTRO DE CHATS LEÍDOS VÍA API Y LOCAL
    const handleSeleccionarChat = async (telefono: string, clienteId: string) => {
        setTelefonoRescate(telefono)

        // Apagamos el puntito verde inmediatamente vía API para ese cliente
        try {
            await fetch('/api/tickets', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    clienteId: clienteId,
                    apagarAlerta: true
                })
            })
            reloadConversaciones()
        } catch (e) {
            console.error('Error apagando alerta', e)
        }
    }

    useEffect(() => {
        if (chatActivoData?.cliente) {
            setEstadoBotOptimista(chatActivoData.cliente.atendidoPorBot)
        }
    }, [chatActivoData])

    const chatEndRef = useRef<HTMLDivElement | null>(null)
    const esPrimeraCargaChat = useRef(true)

    useEffect(() => {
        if (telefonoRescate) {
            esPrimeraCargaChat.current = true
        }
    }, [telefonoRescate])

    useEffect(() => {
        if (esPrimeraCargaChat.current && historialDirecto.length > 0) {
            chatEndRef.current?.scrollIntoView({ behavior: 'auto' })
            esPrimeraCargaChat.current = false
        }
    }, [historialDirecto])

    // --------------------------------------------------------
    // 🚚 LÓGICA DE UNIFICACIÓN, EXTRACCIÓN DE FECHAS Y RESOLUCIÓN DE LEADS FANTASMAS
    // --------------------------------------------------------
    const listaUnificada = useMemo(() => {
        const items: any[] = []
        const telefonosProcesados = new Set<string>()

        const esTextoRecoleccionConfirmada = (m: any) => {
            if (!m || !m.texto) return false
            if (m.texto.includes('RECORDATORIO AUTOMÁTICO')) return false
            const t = m.texto.toLowerCase()
            return t.includes('confirmamos la cita de recolección') || t.includes('cita de recolección para') || t.includes('recolección confirmada')
        }

        const esTextoCitaConfirmada = (m: any) => {
            if (!m || !m.texto) return false
            if (m.texto.includes('RECORDATORIO AUTOMÁTICO')) return false
            const t = m.texto.toLowerCase()
            return t.includes('cita está confirmada') || t.includes('te esperamos en nuestro laboratorio') || t.includes('cita confirmada') || t.includes('agendamos tu cita')
        }

        const extraerFechaYSortValue = (ticket: any, conv: any) => {
            const fuentesTextuales = [
                ticket?.fechaAgendada,
                ticket?.fechaCita,
                ticket?.notasInternas,
                ticket?.fallaReportada
            ]

            const mensajes = conv?.mensajes || []
            for (const m of mensajes) {
                if (m?.texto) fuentesTextuales.push(m.texto)
            }

            for (const fuente of fuentesTextuales) {
                if (fuente) {
                    const parseado = parseTextoCita(String(fuente))
                    if (parseado.formateada) {
                        return parseado
                    }
                }
            }

            return { formateada: null, timestamp: null }
        }

        // 1. Procesamos TODOS los tickets de Neon DB (activos e históricos) para blindar los números procesados
        ticketsBrutos.forEach((ticket: any) => {
            const tel10 = ticket.cliente?.telefono?.replace(/[^0-9]/g, '').slice(-10) || ''
            if (tel10) telefonosProcesados.add(tel10)

            const convAsociada = conversaciones.find((c: any) => c.telefono?.endsWith(tel10))
            const esTallerOficial = ticket.numeroOrden && !ticket.numeroOrden.startsWith('LEAD-')

            const tieneTagRecoleccion = ticket.notasInternas?.includes('[RECOLECCION]')
            const tieneTagEnvio = ticket.notasInternas?.includes('[ENVIO]') || ticket.tipoLogistica === 'ENVIO_PAQUETERIA'
            const tieneConfirmacionChatRecoleccion = convAsociada?.mensajes?.some((m: any) => esTextoRecoleccionConfirmada(m))

            const esRecoleccion = ticket.estado === 'RECOLECCION' || Boolean(tieneTagRecoleccion) || Boolean(tieneConfirmacionChatRecoleccion)
            const esEnvioPaqueteria = Boolean(tieneTagEnvio)

            const tieneTagAgendado = ticket.notasInternas?.includes('[AGENDADO]')
            const tieneConfirmacionChatCita = convAsociada?.mensajes?.some((m: any) => esTextoCitaConfirmada(m))
            const esAgendado = !esRecoleccion && !esEnvioPaqueteria && (ticket.estado === 'AGENDADO' || Boolean(tieneTagAgendado) || Boolean(tieneConfirmacionChatCita))

            const { formateada, timestamp } = extraerFechaYSortValue(ticket, convAsociada)
            let fechaCitaFormateada = formateada

            if (!fechaCitaFormateada) {
                if (esRecoleccion) fechaCitaFormateada = "RECOLECCIÓN PROGRAMADA"
                else if (esAgendado) fechaCitaFormateada = "CITA PROGRAMADA"
            }

            const ultimoMsg = convAsociada?.mensajes?.[0]

            // 🟢 LECTURA DEL PUNTO VERDE DESDE NEON DB
            const requiereAtencion = ticket.cliente?.tieneMensajesSinLeer || convAsociada?.tieneMensajesSinLeer || false
            const ultimaInteraccion = ticket.cliente?.ultimaActividad || convAsociada?.ultimaActividad || ticket.updatedAt

            const botActivoCalculado = convAsociada?.atendidoPorBot === false
                ? false
                : (ticket.botActivo ?? convAsociada?.atendidoPorBot ?? true)

            items.push({
                id: ticket.id,
                tipo: esTallerOficial ? 'taller' : 'lead',
                esAgendado,
                esRecoleccion,
                esEnvioPaqueteria,
                fechaCitaFormateada,
                fechaCitaTimestamp: timestamp,
                requiereAtencion,
                ultimaActividadNum: new Date(ultimaInteraccion).getTime(),
                folio: ticket.numeroOrden,
                nombre: ticket.cliente?.nombre || convAsociada?.nombre || 'Cliente WhatsApp',
                telefono: ticket.cliente?.telefono || convAsociada?.telefono || '',
                equipo: ticket.equipo,
                falla: ticket.fallaReportada,
                estadoTaller: ticket.estado,
                costoReparacion: ticket.costoReparacion || 0,
                botActivo: botActivoCalculado,
                ultimoMensaje: ultimoMsg || null,
                ticketOriginal: ticket,
                clienteId: ticket.clienteId,
                updatedAt: ticket.updatedAt
            })
        })

        // 2. Solo agregamos como 'lead' las conversaciones que NO pertenezcan a clientes con tickets
        conversaciones.forEach((conv: any) => {
            const tel10 = conv.telefono?.replace(/[^0-9]/g, '').slice(-10) || ''
            if (!telefonosProcesados.has(tel10)) {
                telefonosProcesados.add(tel10)
                const ultimoMsg = conv.mensajes?.[0]

                const tieneConfirmacionChatRecoleccion = conv.mensajes?.some((m: any) => esTextoRecoleccionConfirmada(m))
                const tieneConfirmacionChatCita = conv.mensajes?.some((m: any) => esTextoCitaConfirmada(m))
                const esRecoleccion = Boolean(tieneConfirmacionChatRecoleccion)
                const esAgendado = !esRecoleccion && Boolean(tieneConfirmacionChatCita)

                const { formateada, timestamp } = extraerFechaYSortValue(null, conv)
                let fechaCitaFormateada = formateada

                if (!fechaCitaFormateada) {
                    if (esRecoleccion) fechaCitaFormateada = "RECOLECCIÓN PROGRAMADA"
                    else if (esAgendado) fechaCitaFormateada = "CITA PROGRAMADA"
                }

                // 🟢 LECTURA DEL PUNTO VERDE DESDE NEON DB
                const requiereAtencion = conv.tieneMensajesSinLeer || false
                const ultimaInteraccion = conv.ultimaActividad || conv.updatedAt || new Date().toISOString()

                items.push({
                    id: conv.id,
                    tipo: 'lead',
                    esAgendado,
                    esRecoleccion,
                    esEnvioPaqueteria: false,
                    fechaCitaFormateada,
                    fechaCitaTimestamp: timestamp,
                    requiereAtencion,
                    ultimaActividadNum: new Date(ultimaInteraccion).getTime(),
                    folio: `LEAD-${tel10}`,
                    nombre: conv.nombre !== 'Cliente WhatsApp' ? conv.nombre : conv.telefono,
                    telefono: conv.telefono,
                    equipo: 'Consulta WhatsApp',
                    falla: ultimoMsg?.texto || 'Consulta general',
                    estadoTaller: esRecoleccion ? 'RECOLECCION' : (esAgendado ? 'AGENDADO' : 'ESPERANDO_APROBACION'),
                    costoReparacion: 0,
                    botActivo: conv.atendidoPorBot ?? true,
                    ultimoMensaje: ultimoMsg || null,
                    ticketOriginal: null,
                    clienteId: conv.id,
                    updatedAt: conv.updatedAt || new Date().toISOString()
                })
            }
        })

        // =========================================================================
        // 🔄 SORTING ESTILO WHATSAPP
        // =========================================================================
        return items.sort((a, b) => {
            if (a.requiereAtencion && !b.requiereAtencion) return -1
            if (!a.requiereAtencion && b.requiereAtencion) return 1
            return b.ultimaActividadNum - a.ultimaActividadNum
        })
    }, [ticketsBrutos, conversaciones])

    // 📊 KPIS OPERATIVOS & CORTE FINANCIERO DEL MES (APARTADO PRIVADO)
    const { kpis, finanzasMes } = useMemo(() => {
        const fechaActual = new Date()
        const mesActual = fechaActual.getMonth()
        const anioActual = fechaActual.getFullYear()
        const nombreMes = fechaActual.toLocaleDateString('es-MX', {
            month: 'long',
            year: 'numeric',
            timeZone: 'America/Mexico_City'
        })

        let totalGanancias = 0
        let citasCount = 0
        let tallerCount = 0
        let logisticaCount = 0
        let leadsCount = 0
        const ordenesEntregadasMes: any[] = []

        listaUnificada.forEach(i => {
            const esCerrado = i.estadoTaller === 'ENTREGADO' || i.estadoTaller === 'RECHAZADO'

            if (i.estadoTaller === 'ENTREGADO') {
                const f = new Date(i.updatedAt)
                if (f.getMonth() === mesActual && f.getFullYear() === anioActual) {
                    const monto = Number(i.costoReparacion) || 0
                    totalGanancias += monto
                    ordenesEntregadasMes.push(i)
                }
            }

            if (!esCerrado) {
                if (i.esAgendado) citasCount++
                if (i.tipo === 'taller' && ['RECIBIDO', 'EN_DIAGNOSTICO', 'EN_REPARACION'].includes(i.estadoTaller)) tallerCount++
                if (i.esRecoleccion || i.esEnvioPaqueteria) logisticaCount++
                if (i.tipo === 'lead' && !i.esAgendado && !i.esRecoleccion) leadsCount++
            }
        })

        const ticketPromedio = ordenesEntregadasMes.length > 0
            ? Math.round(totalGanancias / ordenesEntregadasMes.length)
            : 0

        return {
            kpis: { citasCount, tallerCount, logisticaCount, leadsCount },
            finanzasMes: {
                total: totalGanancias,
                cantidadEntregados: ordenesEntregadasMes.length,
                ticketPromedio,
                nombreMes: nombreMes.toUpperCase(),
                ordenes: ordenesEntregadasMes
            }
        }
    }, [listaUnificada])

    // 🔍 FILTRADO Y BÚSQUEDA APLICADA
    const listaFiltrada = useMemo(() => {
        return listaUnificada.filter(item => {
            if (soloNoLeidos && !item.requiereAtencion) return false

            const term = busqueda.toLowerCase().trim()
            const coincide = !term ||
                item.nombre?.toLowerCase().includes(term) ||
                item.telefono?.includes(term) ||
                item.folio?.toLowerCase().includes(term) ||
                item.equipo?.toLowerCase().includes(term)

            if (!coincide) return false

            const esHistorico = item.estadoTaller === 'ENTREGADO' || item.estadoTaller === 'RECHAZADO'

            if (filtroPestana === 'historial') return esHistorico
            if (term) return true
            if (esHistorico) return false

            if (filtroPestana === 'citas') return item.esAgendado
            if (filtroPestana === 'taller') return item.tipo === 'taller' || ['RECIBIDO', 'EN_DIAGNOSTICO', 'EN_REPARACION', 'LISTO_PARA_ENTREGA'].includes(item.estadoTaller)
            if (filtroPestana === 'envios') return item.esRecoleccion || item.esEnvioPaqueteria
            if (filtroPestana === 'leads') return item.tipo === 'lead' && !item.esAgendado && !item.esRecoleccion
            return true
        })
    }, [listaUnificada, busqueda, filtroPestana, soloNoLeidos])

    const ticketSeleccionado = useMemo(() => {
        const clientTickets = ticketsBrutos.filter((t: any) => t.cliente?.telefono?.endsWith(telefonoRescate.slice(-10)))
        if (clientTickets.length === 0) return null
        return clientTickets.sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())[0]
    }, [ticketsBrutos, telefonoRescate])

    const itemSeleccionadoActual = listaUnificada.find(i => i.telefono?.endsWith(telefonoRescate.slice(-10)))

    useEffect(() => {
        if (ticketSeleccionado?.costoReparacion) {
            setCostoReparacion(ticketSeleccionado.costoReparacion.toString())
        } else {
            setCostoReparacion('')
        }
    }, [telefonoRescate, ticketSeleccionado?.costoReparacion])

    // --------------------------------------------------------
    // ⚙️ ACCIONES Y MUTACIONES DEL CHAT
    // --------------------------------------------------------
    const handleEnviarMensaje = async () => {
        const cleanNum = telefonoRescate.replace(/[^0-9]/g, '')
        if (cleanNum.length < 10) return alert('Ingresa un número válido')
        if (!mensajeRescate.trim() && !archivoAdjunto) return

        if (archivoAdjunto && !archivoAdjunto.type.startsWith('image/')) {
            const tamanoMB = archivoAdjunto.size / (1024 * 1024)
            if (tamanoMB > 4.2) {
                return alert(`El archivo pesa ${tamanoMB.toFixed(1)} MB. Vercel limita las subidas a un máximo de 4.5 MB.`)
            }
        }

        setEnviandoRescate(true)
        try {
            let archivoListo = archivoAdjunto

            if (archivoAdjunto && archivoAdjunto.type.startsWith('image/')) {
                archivoListo = await comprimirImagen(archivoAdjunto)
                const tamanoFinalMB = archivoListo.size / (1024 * 1024)
                if (tamanoFinalMB > 4.4) {
                    setEnviandoRescate(false)
                    return alert(`La imagen sigue pesando ${tamanoFinalMB.toFixed(1)} MB después de comprimir.`)
                }
            }

            const formData = new FormData()
            formData.append('telefono', telefonoRescate)
            formData.append('mensaje', mensajeRescate)
            if (archivoListo) formData.append('archivo', archivoListo)

            const mensajeSimulado = {
                id: 'temp-' + Date.now(),
                texto: mensajeRescate || `📎 Archivo adjunto`,
                origen: 'BOT',
                createdAt: new Date().toISOString()
            }
            reloadChatDirecto({ ...chatActivoData, mensajes: [...historialDirecto, mensajeSimulado] }, false)
            setEstadoBotOptimista(false)

            const res = await fetch('/api/admin/chat-directo', { method: 'POST', body: formData })
            const data = await res.json().catch(() => ({}))

            if (res.ok) {
                setMensajeRescate('')
                setArchivoAdjunto(null)
                reloadChatDirecto()
                reloadConversaciones()
            } else {
                alert('Error al enviar: ' + (data.error || `Servidor respondió ${res.status}`))
                reloadChatDirecto()
            }
        } catch (err) {
            alert('Error de conexión o archivo demasiado pesado.')
            reloadChatDirecto()
        } finally {
            setEnviandoRescate(false)
        }
    }

    const handleEnviarPlantillaCotizacion = async (telefono: string) => {
        const cleanNum = telefono.replace(/[^0-9]/g, '')
        if (cleanNum.length < 10) return alert('Número inválido')

        const equipoPrompt = prompt('Escribe el nombre del equipo a cotizar:', ticketSeleccionado?.equipo || 'su equipo')
        if (equipoPrompt === null) return

        const rangoCostoPrompt = prompt('Escribe la cotización a enviar:', costoReparacion ? `$${costoReparacion} MXN` : '$350 y $600 MXN')
        if (rangoCostoPrompt === null) return

        setEnviandoRescate(true)
        try {
            const formData = new FormData()
            formData.append('telefono', telefono)
            formData.append('usarPlantilla', 'true')
            formData.append('equipo', equipoPrompt)
            formData.append('rangoCosto', rangoCostoPrompt)

            const res = await fetch('/api/admin/chat-directo', { method: 'POST', body: formData })
            if (res.ok) {
                alert('🚀 Plantilla enviada con éxito.')
                setEstadoBotOptimista(false)
                reloadChatDirecto()
                reloadConversaciones()
            } else {
                alert('🔴 Error al enviar plantilla.')
            }
        } catch (err) {
            alert('Error de conexión')
        } finally {
            setEnviandoRescate(false)
        }
    }

    const toggleBotActual = async () => {
        if (!telefonoRescate) return
        const nuevoEstado = !estadoBotOptimista
        setEstadoBotOptimista(nuevoEstado)

        try {
            const res = await fetch('/api/admin/chat-directo', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ telefono: telefonoRescate, botActivo: nuevoEstado })
            })
            if (res.ok) {
                reloadConversaciones()
                reloadTickets()
                reloadChatDirecto()
            } else {
                setEstadoBotOptimista(!nuevoEstado)
            }
        } catch (err) {
            setEstadoBotOptimista(!nuevoEstado)
        }
    }

    const cambiarEstatusTaller = async (nuevoEstado: string) => {
        if (!ticketSeleccionado?.id) return
        const estadosManuales = ['RECIBIDO', 'EN_DIAGNOSTICO', 'EN_REPARACION', 'AGENDADO', 'RECOLECCION']
        const apagarBot = estadosManuales.includes(nuevoEstado)

        try {
            const payload: any = {
                ticketId: ticketSeleccionado.id,
                nuevoEstado: nuevoEstado,
                botActivo: !apagarBot,
                reenviarNotificacion: true
            }

            if (costoReparacion && !isNaN(Number(costoReparacion)) && Number(costoReparacion) > 0) {
                payload.costoReparacion = parseFloat(costoReparacion)
            }

            const res = await fetch('/api/tickets', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            })

            const data = await res.json().catch(() => ({}))

            if (res.ok) {
                reloadTickets()
                reloadConversaciones()
                reloadChatDirecto()
            } else {
                alert(data.error || 'No se pudo cambiar el estatus de la orden.')
            }
        } catch (error) {
            console.error('Error cambiando estatus:', error)
            alert('Error de conexión al cambiar el estatus.')
        }
    }

    const guardarPresupuestoYEnviar = async () => {
        if (!costoReparacion || isNaN(Number(costoReparacion))) return alert("Ingresa un costo numérico válido.")

        try {
            const res = await fetch('/api/tickets', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    ticketId: ticketSeleccionado.id,
                    nuevoEstado: 'ESPERANDO_APROBACION',
                    costoReparacion: parseFloat(costoReparacion),
                    notasDiagnostico,
                    botActivo: true
                })
            })

            if (res.ok) {
                setMostrarModalPresupuesto(false)
                reloadTickets()
                reloadConversaciones()
                reloadChatDirecto()
                alert(`💰 Cotización inyectada. IA Reactivada.`)
            }
        } catch (err) {
            alert("Error al guardar presupuesto")
        }
    }

    const handleDesecharLead = async (clienteId: string) => {
        if (!confirm("¿Estás seguro de purgar este prospecto de Neon DB?")) return
        try {
            const res = await fetch(`/api/tickets?clienteId=${clienteId}`, { method: 'DELETE' })
            if (res.ok) {
                setTelefonoRescate('')
                reloadTickets()
                reloadConversaciones()
            }
        } catch (err) {
            alert("Error al eliminar lead")
        }
    }

    const dispararRecordatoriosManual = async () => {
        try {
            const res = await fetch('/api/admin/seguimiento-72h', { method: 'POST' })
            const data = await res.json()
            if (res.ok) {
                alert(`⚡ Barrido de 72h completado. Se enviaron ${data.enviados} plantillas de seguimiento.`)
                reloadTickets()
                reloadConversaciones()
            }
        } catch (err) {
            alert("Error de conexión al ejecutar el barrido de 72h")
        }
    }

    const ejecutarLogout = async () => {
        const res = await fetch('/api/admin/logout', { method: 'POST' })
        if (res.ok) router.push('/admin/login')
    }

    // --------------------------------------------------------
    // 🗑️ SELECCIÓN MASIVA Y PURGA DEFINITIVA
    // --------------------------------------------------------
    const toggleSeleccion = (id: string) => {
        setSeleccionados(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])
    }

    const toggleSeleccionarTodo = () => {
        if (seleccionados.length === listaFiltrada.length) {
            setSeleccionados([])
        } else {
            setSeleccionados(listaFiltrada.map(i => i.id))
        }
    }

    const handlePurgarLote = async () => {
        if (!confirm(`¿Confirmas eliminar de forma definitiva ${seleccionados.length} registros seleccionados de Neon DB?`)) return
        setPurgandoLote(true)
        try {
            const res = await fetch('/api/admin/purgar-leads', {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ids: seleccionados })
            })
            const data = await res.json()

            if (res.ok && data.success) {
                setSeleccionados([])
                reloadTickets()
                reloadConversaciones()
                alert(data.mensaje || 'Registros purgados exitosamente.')
            } else {
                alert(`🔴 ${data.error || 'Ocurrió un error al purgar los registros.'}`)
            }
        } catch (e) {
            alert('Error de conexión con el servidor.')
        } finally {
            setPurgandoLote(false)
        }
    }

    // --------------------------------------------------------
    // 🎮 INYECCIÓN DE DIAGNÓSTICO DESDE GAMEPAD TESTER
    // --------------------------------------------------------
    const inyectarDiagnosticoGamepad = async () => {
        if (!ticketSeleccionado?.id) return alert("Selecciona primero una orden de taller en el panel.")

        const fallas: string[] = []
        if (fallaRapida.stickIzq) fallas.push("Drift Stick Izquierdo / L3")
        if (fallaRapida.stickDer) fallas.push("Drift Stick Derecho / R3")
        if (fallaRapida.gatillos) fallas.push("Falla en Gatillos (L2/R2 / LB/RB)")
        if (fallaRapida.botones) fallas.push("Falla en Botones de Acción / Membrana")

        const diagnosticoTexto = fallas.length > 0
            ? `[TESTER HW]: ${fallas.join(' | ')}`
            : '[TESTER HW]: Control verificado - Sin drift ni anomalías detectadas.'

        try {
            await fetch('/api/tickets', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    ticketId: ticketSeleccionado.id,
                    notasDiagnostico: diagnosticoTexto
                })
            })
            alert(`Diagnóstico guardado en orden ${ticketSeleccionado.numeroOrden}`)
            setModalGamepadAbierto(false)
            reloadTickets()
        } catch (e) {
            alert("Error al inyectar diagnóstico.")
        }
    }

    if (!ticketsBrutos.length && !conversacionesData && !cargandoHistorial && esPrimeraCargaChat.current) {
        return <div className="h-screen bg-black text-emerald-400 flex flex-col items-center justify-center font-mono">
            <span className="text-4xl mb-4 animate-bounce">⚡</span>
            Cargando Soltecot Dashboard v2.1...
        </div>
    }

    return (
        <div className="h-screen bg-zinc-950 text-white flex flex-col font-sans overflow-hidden relative">

            {/* 🔝 CABECERA CONTROL CENTER */}
            <header className="h-16 bg-zinc-950 border-b border-zinc-900 px-4 flex items-center justify-between shrink-0">
                <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-lg bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center text-emerald-400 font-mono font-bold text-lg">
                        S
                    </div>
                    <div>
                        <h1 className="text-sm font-bold text-white font-mono tracking-wide flex items-center gap-2">
                            SOLTECOT <span className="text-[10px] bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 px-2 py-0.5 rounded font-mono">v2.1 PROD</span>
                        </h1>
                        <p className="text-[10px] text-zinc-500 font-mono hidden sm:block">Laboratorio & Sistema Logístico Nacional</p>
                    </div>
                </div>

                <div className="flex items-center gap-2">
                    <button onClick={() => setModalCatalogoAbierto(true)} className="bg-amber-950/60 hover:bg-amber-900 border border-amber-700/60 text-amber-300 text-xs font-bold px-3 py-2 rounded-xl transition-all flex items-center gap-1.5 shadow-md" title="Administrar catálogo de precios y tiempos de entrega">
                        🏷️ <span className="hidden sm:inline">Precios</span>
                    </button>
                    <button onClick={() => setModalGamepadAbierto(true)} className="bg-indigo-950/60 hover:bg-indigo-900 border border-indigo-700/60 text-indigo-300 text-xs font-bold px-3 py-2 rounded-xl transition-all flex items-center gap-1.5 shadow-md" title="Probar controles y diagnosticar fallas">
                        🎮 <span className="hidden sm:inline">Tester HW</span>
                    </button>
                    <button onClick={() => setModalFinanzasAbierto(true)} className="bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 text-xs font-bold px-3 py-2 rounded-xl transition-all flex items-center gap-1.5" title="Ver corte financiero del mes">
                        📊 <span className="hidden md:inline">Finanzas</span>
                    </button>
                    <Link href="/admin/ingreso" className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold px-3 py-2 rounded-xl transition-all flex items-center gap-1.5 shadow-lg shadow-emerald-950/50">
                        <span>➕</span><span className="hidden md:inline">Nueva Orden</span>
                    </Link>
                    <button onClick={dispararRecordatoriosManual} className="bg-zinc-900 hover:bg-zinc-800 text-amber-400 border border-amber-900/40 text-xs font-bold px-3 py-2 rounded-xl transition-all flex items-center gap-1.5" title="Ejecutar barrido manual de 72h">
                        <span>🔔</span><span className="hidden lg:inline">Sweep 72h</span>
                    </button>
                    <button onClick={() => setModalInactividadAbierto(true)} className="bg-zinc-900 hover:bg-zinc-800 text-zinc-300 border border-zinc-800 text-xs font-bold px-3 py-2 rounded-xl transition-colors" title="Configurar días inhábiles">
                        🌴 <span className="hidden lg:inline">Vacaciones</span>
                    </button>
                    <button onClick={ejecutarLogout} className="bg-zinc-900 hover:bg-zinc-800 text-rose-400 border border-zinc-800 text-xs p-2 rounded-xl font-bold transition-colors" title="Cerrar sesión">
                        🚪
                    </button>
                </div>
            </header>

            {/* 📊 BARRA KPIS OPERATIVOS */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 p-4 bg-zinc-900/40 border-b border-zinc-900 shrink-0">
                <div onClick={() => setFiltroPestana('citas')} className={`cursor-pointer p-3.5 rounded-2xl border transition-all ${filtroPestana === 'citas' ? 'bg-emerald-950/30 border-emerald-500/50 shadow-lg' : 'bg-zinc-950 border-zinc-900 hover:border-zinc-800'}`}>
                    <div className="flex justify-between items-center text-[10px] sm:text-xs text-zinc-400 font-mono">
                        <span>📍 CITAS LABORATORIO</span>
                        <span className="text-emerald-400">📅</span>
                    </div>
                    <div className="text-xl sm:text-2xl font-bold text-white mt-1 font-mono">{kpis.citasCount}</div>
                </div>

                <div onClick={() => setFiltroPestana('taller')} className={`cursor-pointer p-3.5 rounded-2xl border transition-all ${filtroPestana === 'taller' ? 'bg-purple-950/30 border-purple-500/50 shadow-lg' : 'bg-zinc-950 border-zinc-900 hover:border-zinc-800'}`}>
                    <div className="flex justify-between items-center text-[10px] sm:text-xs text-zinc-400 font-mono">
                        <span>🛠 BANCO DE TRABAJO</span>
                        <span className="text-purple-400">⚙️</span>
                    </div>
                    <div className="text-xl sm:text-2xl font-bold text-white mt-1 font-mono">{kpis.tallerCount}</div>
                </div>

                <div onClick={() => setFiltroPestana('envios')} className={`cursor-pointer p-3.5 rounded-2xl border transition-all ${filtroPestana === 'envios' ? 'bg-blue-950/30 border-blue-500/50 shadow-lg' : 'bg-zinc-950 border-zinc-900 hover:border-zinc-800'}`}>
                    <div className="flex justify-between items-center text-[10px] sm:text-xs text-zinc-400 font-mono">
                        <span>📦 LOGÍSTICA & ENVÍOS</span>
                        <span className="text-blue-400">🚚</span>
                    </div>
                    <div className="text-xl sm:text-2xl font-bold text-white mt-1 font-mono">{kpis.logisticaCount}</div>
                </div>

                <div onClick={() => setFiltroPestana('leads')} className={`cursor-pointer p-3.5 rounded-2xl border transition-all ${filtroPestana === 'leads' ? 'bg-amber-950/30 border-amber-500/50 shadow-lg' : 'bg-zinc-950 border-zinc-900 hover:border-zinc-800'}`}>
                    <div className="flex justify-between items-center text-[10px] sm:text-xs text-zinc-400 font-mono">
                        <span>🔴 PROSPECTOS / LEADS</span>
                        <span className="text-amber-400">💬</span>
                    </div>
                    <div className="text-xl sm:text-2xl font-bold text-white mt-1 font-mono">{kpis.leadsCount}</div>
                </div>
            </div>

            {/* 🔍 BARRA DE BÚSQUEDA Y PESTAÑAS */}
            <div className="px-4 py-3 bg-zinc-950 border-b border-zinc-900 flex flex-col sm:flex-row items-center justify-between gap-3 shrink-0">
                <div className="w-full sm:w-auto flex items-center gap-1.5 overflow-x-auto text-xs font-mono pb-1 sm:pb-0 hide-scrollbar">
                    <button onClick={() => setFiltroPestana('citas')} className={`px-3 py-1.5 rounded-xl border transition-all whitespace-nowrap ${filtroPestana === 'citas' ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/40 font-bold' : 'text-zinc-400 border-transparent hover:text-zinc-200'}`}>
                        📍 Citas
                    </button>
                    <button onClick={() => setFiltroPestana('taller')} className={`px-3 py-1.5 rounded-xl border transition-all whitespace-nowrap ${filtroPestana === 'taller' ? 'bg-purple-500/20 text-purple-400 border-purple-500/40 font-bold' : 'text-zinc-400 border-transparent hover:text-zinc-200'}`}>
                        🛠 Taller
                    </button>
                    <button onClick={() => setFiltroPestana('envios')} className={`px-3 py-1.5 rounded-xl border transition-all whitespace-nowrap ${filtroPestana === 'envios' ? 'bg-blue-500/20 text-blue-400 border-blue-500/40 font-bold' : 'text-zinc-400 border-transparent hover:text-zinc-200'}`}>
                        📦 Logística
                    </button>
                    <button onClick={() => setFiltroPestana('leads')} className={`px-3 py-1.5 rounded-xl border transition-all whitespace-nowrap ${filtroPestana === 'leads' ? 'bg-amber-500/20 text-amber-400 border-amber-500/40 font-bold' : 'text-zinc-400 border-transparent hover:text-zinc-200'}`}>
                        🔴 Leads
                    </button>
                    <button onClick={() => setFiltroPestana('historial')} className={`px-3 py-1.5 rounded-xl border transition-all whitespace-nowrap ${filtroPestana === 'historial' ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/40 font-bold' : 'text-zinc-400 border-transparent hover:text-zinc-200'}`}>
                        🗄️ Historial
                    </button>
                    <button onClick={() => setFiltroPestana('todos')} className={`px-3 py-1.5 rounded-xl border transition-all whitespace-nowrap ${filtroPestana === 'todos' ? 'bg-zinc-800 text-white border-zinc-700 font-bold' : 'text-zinc-500 border-transparent hover:text-zinc-300'}`}>
                        📋 Todos
                    </button>
                </div>

                <div className="flex items-center gap-2 w-full sm:w-auto">
                    <button
                        onClick={() => setSoloNoLeidos(!soloNoLeidos)}
                        className={`text-xs px-3 py-1.5 rounded-xl font-bold flex items-center gap-1.5 transition-colors border ${soloNoLeidos ? 'bg-rose-500/20 text-rose-400 border-rose-500/40' : 'bg-zinc-900 hover:bg-zinc-800 text-zinc-400 border-zinc-800'}`}
                        title="Filtrar solo chats sin responder"
                    >
                        <span>🟢</span>
                        <span className="hidden md:inline">No Leídos</span>
                    </button>

                    {seleccionados.length > 0 && (
                        <button onClick={handlePurgarLote} disabled={purgandoLote} className="bg-rose-950/60 hover:bg-rose-900 border border-rose-700 text-rose-300 text-xs px-3 py-1.5 rounded-xl font-bold flex items-center gap-1 shadow-md">
                            🗑️ Purgar ({seleccionados.length})
                        </button>
                    )}
                    <div className="w-full sm:w-72 relative">
                        <input
                            type="text"
                            value={busqueda}
                            onChange={(e) => setBusqueda(e.target.value)}
                            placeholder="🔍 Buscar cliente o folio..."
                            className="w-full bg-zinc-900 border border-zinc-800 rounded-xl px-3 py-2 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-emerald-500 font-mono transition-all"
                        />
                    </div>
                </div>
            </div>

            {/* 📋 VISTA EN LISTA DE CLIENTES Y ORDENES */}
            <div className="flex-1 overflow-y-auto p-2 sm:p-4 space-y-2">
                <div className="flex items-center justify-between text-[10px] sm:text-[11px] text-zinc-500 px-1 sm:px-2 font-mono pb-1">
                    <label className="flex items-center gap-1.5 cursor-pointer">
                        <input
                            type="checkbox"
                            checked={seleccionados.length > 0 && seleccionados.length === listaFiltrada.length}
                            onChange={toggleSeleccionarTodo}
                            className="rounded border-zinc-800 bg-zinc-900 accent-emerald-500"
                        />
                        <span>Selec. Todos</span>
                    </label>
                    <span>{listaFiltrada.length} regs</span>
                </div>

                {listaFiltrada.length === 0 ? (
                    <div className="text-center py-12 text-zinc-600 font-mono text-[11px] sm:text-xs">
                        No hay registros con este filtro.
                    </div>
                ) : (
                    listaFiltrada.map((item) => {
                        const estaSeleccionado = telefonoRescate.endsWith(item.telefono?.slice(-10) || 'xyz')

                        return (
                            <div
                                key={item.id}
                                onClick={() => handleSeleccionarChat(item.telefono, item.clienteId)}
                                className={`p-2.5 sm:p-4 rounded-xl border cursor-pointer transition-all flex flex-col gap-2 shadow-sm ${estaSeleccionado
                                    ? 'bg-zinc-900 border-emerald-500/80 shadow-emerald-900/20'
                                    : item.requiereAtencion
                                        ? 'bg-rose-950/20 border-rose-500/50 hover:bg-rose-950/40 shadow-rose-900/10'
                                        : 'bg-zinc-950/60 border-zinc-900 hover:border-zinc-800'
                                    }`}
                            >
                                {/* FILA 1: Checkbox, Avatar, Nombre, Etiquetas y Fecha Cita */}
                                <div className="flex items-start sm:items-center justify-between gap-2">
                                    <div className="flex items-center gap-2 min-w-0">
                                        <input
                                            type="checkbox"
                                            checked={seleccionados.includes(item.id)}
                                            onClick={(e) => e.stopPropagation()}
                                            onChange={() => toggleSeleccion(item.id)}
                                            className="rounded border-zinc-800 bg-zinc-900 accent-emerald-500 shrink-0"
                                        />
                                        <div className="relative shrink-0">
                                            <div className="w-8 h-8 sm:w-10 sm:h-10 rounded-lg sm:rounded-xl bg-zinc-900 border border-zinc-800 flex items-center justify-center font-bold text-emerald-400 font-mono text-xs sm:text-sm">
                                                {item.nombre?.slice(0, 2).toUpperCase() || 'WA'}
                                            </div>
                                            {item.requiereAtencion && (
                                                <span className="absolute -top-1 -right-1 flex h-3 w-3">
                                                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75"></span>
                                                    <span className="relative inline-flex rounded-full h-3 w-3 bg-rose-500 border border-zinc-900"></span>
                                                </span>
                                            )}
                                        </div>
                                        <div className="min-w-0">
                                            <div className="flex items-center gap-1.5 flex-wrap">
                                                <h3 className={`text-xs sm:text-sm text-white truncate ${item.requiereAtencion ? 'font-black' : 'font-semibold'}`}>
                                                    {item.nombre}
                                                </h3>
                                                {!item.botActivo && !item.requiereAtencion && (
                                                    <span className="text-[8px] bg-rose-500/10 text-rose-500/60 border border-rose-500/20 px-1 py-0.5 rounded font-mono font-bold shrink-0">
                                                        MANUAL
                                                    </span>
                                                )}
                                            </div>
                                            <p className="text-[10px] text-zinc-400 font-mono mt-0.5">📱 {item.telefono}</p>
                                        </div>
                                    </div>

                                    {item.fechaCitaFormateada && (
                                        <span className="shrink-0 bg-emerald-950/90 border border-emerald-500/80 text-emerald-300 text-[9px] sm:text-[10px] font-mono font-bold px-1.5 sm:px-2 py-0.5 rounded-md flex items-center gap-1">
                                            <span>📅</span>
                                            <span className="hidden sm:inline">{item.fechaCitaFormateada}</span>
                                            <span className="sm:hidden">{item.fechaCitaFormateada.split('|')[0]}</span>
                                        </span>
                                    )}
                                </div>

                                {/* FILA 2: Equipo y Último mensaje */}
                                <div className="pl-0 sm:pl-[3.25rem] w-full">
                                    <div className="flex items-center justify-between gap-2">
                                        <p className="text-[11px] sm:text-xs text-zinc-300 font-semibold truncate flex-1">💻 {item.equipo}</p>
                                        {item.estadoTaller === 'ENTREGADO' && (
                                            <span className="text-[10px] bg-emerald-950/60 text-emerald-400 border border-emerald-800/80 px-1.5 py-0.5 rounded-md font-mono font-bold shrink-0">
                                                💰 ${Number(item.costoReparacion || 0).toLocaleString('es-MX')}
                                            </span>
                                        )}
                                    </div>
                                    <p className={`text-[10px] sm:text-[11px] truncate mt-0.5 line-clamp-1 ${item.requiereAtencion ? 'text-white font-medium italic' : 'text-zinc-500'}`}>
                                        {item.requiereAtencion && item.ultimoMensaje?.texto
                                            ? `💬 ${item.ultimoMensaje.texto}`
                                            : item.falla}
                                    </p>
                                </div>

                                {/* FILA 3: Badges de Estado y Folio */}
                                <div className="flex items-center justify-between pt-1.5 sm:pt-2 border-t border-zinc-900/50 mt-1 pl-0 sm:pl-[3.25rem]">
                                    <div className="flex gap-1.5">
                                        {item.esEnvioPaqueteria ? (
                                            <span className="bg-blue-500/15 border border-blue-500/30 text-blue-400 text-[8px] sm:text-[9px] font-mono font-bold px-1.5 py-0.5 rounded uppercase">
                                                PAQUETEXPRESS
                                            </span>
                                        ) : item.esRecoleccion ? (
                                            <span className="bg-amber-500/15 border border-amber-500/30 text-amber-400 text-[8px] sm:text-[9px] font-mono font-bold px-1.5 py-0.5 rounded uppercase">
                                                RECOLECCIÓN
                                            </span>
                                        ) : item.esAgendado ? (
                                            <span className="bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 text-[8px] sm:text-[9px] font-mono font-bold px-1.5 py-0.5 rounded uppercase">
                                                CITA TALLER
                                            </span>
                                        ) : (
                                            <span className={`text-[8px] sm:text-[9px] font-mono uppercase px-1.5 py-0.5 rounded ${item.estadoTaller === 'ENTREGADO' ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 font-bold' :
                                                item.estadoTaller === 'RECHAZADO' ? 'bg-rose-500/20 text-rose-400 border border-rose-500/30 font-bold' :
                                                    'text-zinc-500 bg-zinc-900 border border-zinc-800'
                                                }`}>
                                                {item.estadoTaller?.replace(/_/g, ' ') || 'PROSPECTO'}
                                            </span>
                                        )}
                                    </div>
                                    <span className="text-[9px] sm:text-[10px] font-mono text-zinc-500">
                                        {item.folio}
                                    </span>
                                </div>
                            </div>
                        )
                    })
                )}
            </div>

            {/* 🚪 MODAL SLIDE-OVER LATERAL (CHAT) */}
            {telefonoRescate && (
                <div
                    className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-sm transition-opacity"
                    onClick={() => setTelefonoRescate('')}
                >
                    <div
                        className="w-full md:w-[650px] lg:w-[750px] bg-zinc-950 border-l border-zinc-800 h-full flex flex-col shadow-2xl animate-in slide-in-from-right duration-300 relative"
                        onClick={(e) => e.stopPropagation()}
                    >
                        <button
                            onClick={() => setTelefonoRescate('')}
                            className="absolute top-4 left-4 z-50 bg-zinc-900 border border-zinc-800 text-zinc-400 hover:text-white p-2 rounded-xl text-xs font-mono font-bold flex items-center gap-1 shadow-md opacity-70 hover:opacity-100"
                        >
                            <span>❌</span>
                        </button>

                        <div className="flex-1 pt-12 overflow-hidden flex flex-col">
                            <ChatPanel
                                telefonoRescate={telefonoRescate}
                                setTelefonoRescate={setTelefonoRescate}
                                itemSeleccionadoActual={itemSeleccionadoActual}
                                ticketSeleccionado={ticketSeleccionado}
                                costoReparacion={costoReparacion}
                                setCostoReparacion={setCostoReparacion}
                                estadoBotDirecto={estadoBotOptimista}
                                toggleBotActual={toggleBotActual}
                                cambiarEstatusTaller={cambiarEstatusTaller}
                                guardarPresupuestoYEnviar={guardarPresupuestoYEnviar}
                                handleDesecharLead={handleDesecharLead}
                                setTicketDetalle={setTicketDetalle}
                                cargandoHistorial={cargandoHistorial}
                                historialDirecto={historialDirecto}
                                chatEndRef={chatEndRef}
                                handleEnviarPlantillaCotizacion={handleEnviarPlantillaCotizacion}
                                mensajeRescate={mensajeRescate}
                                setMensajeRescate={setMensajeRescate}
                                archivoAdjunto={archivoAdjunto}
                                setArchivoAdjunto={setArchivoAdjunto}
                                enviandoRescate={enviandoRescate}
                                handleEnviarMensaje={handleEnviarMensaje}
                            />
                        </div>
                    </div>
                </div>
            )}

            {/* 📊 MODAL PRIVADO DE FINANZAS / CORTE MENSUAL */}
            {modalFinanzasAbierto && (
                <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 backdrop-blur-sm p-4 animate-in fade-in duration-200" onClick={() => setModalFinanzasAbierto(false)}>
                    <div className="bg-zinc-950 border border-zinc-800 rounded-2xl w-full max-w-2xl max-h-[85vh] flex flex-col overflow-hidden shadow-2xl" onClick={(e) => e.stopPropagation()}>
                        <div className="p-4 border-b border-zinc-800 flex justify-between items-center bg-zinc-900">
                            <div>
                                <h3 className="text-white font-bold font-mono text-sm flex items-center gap-2">
                                    📊 Corte Financiero & Resumen Mensual
                                </h3>
                                <p className="text-[11px] text-zinc-400 font-mono mt-0.5">{finanzasMes.nombreMes}</p>
                            </div>
                            <button onClick={() => setModalFinanzasAbierto(false)} className="text-zinc-400 hover:text-white font-bold px-2 py-1">
                                ❌
                            </button>
                        </div>

                        <div className="p-5 space-y-5 overflow-y-auto">
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                <div className="p-4 rounded-2xl bg-emerald-950/30 border border-emerald-500/40">
                                    <p className="text-[10px] font-mono text-emerald-400 uppercase">Ingresos del Mes</p>
                                    <p className="text-2xl font-bold text-white font-mono mt-1">
                                        ${finanzasMes.total.toLocaleString('es-MX')} <span className="text-xs text-zinc-400">MXN</span>
                                    </p>
                                </div>

                                <div className="p-4 rounded-2xl bg-zinc-900 border border-zinc-800">
                                    <p className="text-[10px] font-mono text-zinc-400 uppercase">Equipos Entregados</p>
                                    <p className="text-2xl font-bold text-white font-mono mt-1">
                                        {finanzasMes.cantidadEntregados}
                                    </p>
                                </div>

                                <div className="p-4 rounded-2xl bg-zinc-900 border border-zinc-800">
                                    <p className="text-[10px] font-mono text-zinc-400 uppercase">Ticket Promedio</p>
                                    <p className="text-2xl font-bold text-amber-400 font-mono mt-1">
                                        ${finanzasMes.ticketPromedio.toLocaleString('es-MX')}
                                    </p>
                                </div>
                            </div>

                            <div>
                                <h4 className="text-xs font-mono font-bold text-zinc-400 uppercase mb-2.5">
                                    Desglose de Servicios Entregados ({finanzasMes.ordenes.length})
                                </h4>
                                {finanzasMes.ordenes.length === 0 ? (
                                    <p className="text-xs text-zinc-600 font-mono text-center py-8 bg-zinc-900/40 rounded-xl border border-zinc-900">
                                        Aún no hay equipos entregados registrados en este mes.
                                    </p>
                                ) : (
                                    <div className="space-y-2">
                                        {finanzasMes.ordenes.map((ord) => (
                                            <div
                                                key={ord.id}
                                                onClick={() => {
                                                    setModalFinanzasAbierto(false)
                                                    handleSeleccionarChat(ord.telefono, ord.clienteId)
                                                }}
                                                className="p-3 rounded-xl bg-zinc-900/70 hover:bg-zinc-900 border border-zinc-800/80 flex items-center justify-between gap-3 cursor-pointer transition-colors"
                                            >
                                                <div className="min-w-0">
                                                    <div className="flex items-center gap-2">
                                                        <span className="text-[10px] font-mono text-zinc-400 bg-zinc-950 px-2 py-0.5 rounded border border-zinc-800">
                                                            {ord.folio}
                                                        </span>
                                                        <p className="text-xs font-bold text-white truncate">{ord.nombre}</p>
                                                    </div>
                                                    <p className="text-[11px] text-zinc-400 truncate mt-0.5">💻 {ord.equipo}</p>
                                                </div>
                                                <span className="text-xs font-mono font-bold text-emerald-400 bg-emerald-950/60 border border-emerald-800/60 px-2.5 py-1 rounded-lg shrink-0">
                                                    +${Number(ord.costoReparacion || 0).toLocaleString('es-MX')}
                                                </span>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* 🎮 MODAL TESTER HW PROPIO (/admin/tester) CON INYECCIÓN DE DIAGNÓSTICO */}
            {modalGamepadAbierto && (
                <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/80 backdrop-blur-sm p-4 animate-in fade-in duration-200">
                    <div className="bg-zinc-950 border border-zinc-800 rounded-2xl w-full max-w-6xl h-[88vh] flex flex-col overflow-hidden shadow-2xl">
                        <div className="p-3 border-b border-zinc-800 flex justify-between items-center bg-zinc-900">
                            <div className="flex items-center gap-3">
                                <h3 className="text-white font-bold font-mono text-sm flex items-center gap-2">
                                    🎮 Soltecot Hardware Tester & Diagnóstico
                                </h3>
                                <Link
                                    href="/admin/tester"
                                    target="_blank"
                                    className="text-[11px] font-mono bg-indigo-950/80 hover:bg-indigo-900 text-indigo-300 border border-indigo-700/60 px-2.5 py-1 rounded-lg transition-colors"
                                >
                                    ↗ Pantalla Completa
                                </Link>
                            </div>
                            <button onClick={() => setModalGamepadAbierto(false)} className="text-zinc-400 hover:text-white font-bold px-2 py-1">
                                ❌
                            </button>
                        </div>
                        <div className="flex-1 flex flex-col lg:flex-row overflow-hidden">
                            <iframe
                                src="/admin/tester"
                                className="flex-1 bg-zinc-950 border-none w-full h-full"
                                allow="gamepad; autoplay"
                            />
                            <div className="w-full lg:w-72 bg-zinc-950 border-t lg:border-t-0 lg:border-l border-zinc-800 p-4 flex flex-col justify-between shrink-0">
                                <div>
                                    <h4 className="text-xs font-mono font-bold text-amber-400 uppercase mb-3">Diagnóstico Rápido</h4>
                                    <p className="text-[11px] text-zinc-400 mb-3">
                                        Marca las fallas detectadas para inyectarlas directamente al diagnóstico de la orden activa.
                                    </p>
                                    <div className="space-y-2 text-xs">
                                        <label className="flex items-center gap-2 cursor-pointer">
                                            <input type="checkbox" checked={fallaRapida.stickIzq} onChange={e => setFallaRapida({ ...fallaRapida, stickIzq: e.target.checked })} className="accent-indigo-500" />
                                            <span>Drift Stick Izquierdo / L3</span>
                                        </label>
                                        <label className="flex items-center gap-2 cursor-pointer">
                                            <input type="checkbox" checked={fallaRapida.stickDer} onChange={e => setFallaRapida({ ...fallaRapida, stickDer: e.target.checked })} className="accent-indigo-500" />
                                            <span>Drift Stick Derecho / R3</span>
                                        </label>
                                        <label className="flex items-center gap-2 cursor-pointer">
                                            <input type="checkbox" checked={fallaRapida.gatillos} onChange={e => setFallaRapida({ ...fallaRapida, gatillos: e.target.checked })} className="accent-indigo-500" />
                                            <span>Falla en Gatillos (L2/R2 / LB/RB)</span>
                                        </label>
                                        <label className="flex items-center gap-2 cursor-pointer">
                                            <input type="checkbox" checked={fallaRapida.botones} onChange={e => setFallaRapida({ ...fallaRapida, botones: e.target.checked })} className="accent-indigo-500" />
                                            <span>Falla Botones Acción / Membrana</span>
                                        </label>
                                    </div>
                                </div>
                                <button onClick={inyectarDiagnosticoGamepad} className="mt-4 bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs py-2.5 rounded-xl transition-all shadow-md">
                                    📋 Inyectar a Ficha Técnica
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* 🧩 MODALES SUPERPUESTOS */}
            <ModalCatalogo
                isOpen={modalCatalogoAbierto}
                onClose={() => setModalCatalogoAbierto(false)}
            />

            <ModalTicket
                ticketDetalle={ticketDetalle}
                mostrarModalPresupuesto={mostrarModalPresupuesto}
                costoReparacion={costoReparacion}
                notasDiagnostico={notasDiagnostico}
                onCloseDetalle={() => setTicketDetalle(null)}
                onClosePresupuesto={() => setMostrarModalPresupuesto(false)}
                setCostoReparacion={setCostoReparacion}
                setNotasDiagnostico={setNotasDiagnostico}
                onGuardarPresupuesto={guardarPresupuestoYEnviar}
                onReloadTickets={reloadTickets}
            />

            <ModalBloqueos
                isOpen={modalInactividadAbierto}
                onClose={() => setModalInactividadAbierto(false)}
            />
        </div>
    )
}