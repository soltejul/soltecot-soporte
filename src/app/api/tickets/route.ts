import { NextResponse } from 'next/server'
import { google } from 'googleapis'
import { prisma } from '../../../lib/prisma'
import { obtenerOCrearCarpetaFolio, subirFotoEvidencia } from '@/src/lib/googleDrive'

export const dynamic = 'force-dynamic'

const WHATSAPP_TOKEN = (
    process.env.WHATSAPP_TOKEN ||
    process.env.NEXT_PUBLIC_WHATSAPP_TOKEN ||
    process.env.META_TOKEN
)?.trim()

const PHONE_NUMBER_ID = (
    process.env.PHONE_NUMBER_ID ||
    process.env.WHATSAPP_PHONE_NUMBER_ID ||
    process.env.NEXT_PUBLIC_WHATSAPP_PHONE_NUMBER_ID ||
    process.env.META_PHONE_NUMBER_ID
)?.trim()

const CALENDAR_ID = 'juliolopez@soltecot.com'

// 🚚 MAPEO DE ESTATUS HUMANIZADO PARA PARÁMETRO DE PLANTILLA META
const MAPEO_ESTATUS_HUMANO: Record<string, string> = {
    AGENDADO: '📍 CITA CONFIRMADA EN LABORATORIO - Responde "CONFIRMAR" para registrar tu visita.',
    RECOLECCION: '🚚 RECOLECCIÓN AGENDADA - Responde "OK" para validar tu solicitud de envío.',
    RECIBIDO: '⚙️ RECIBIDO EN LABORATORIO - Responde "ENTERADO" para confirmar la recepción de tu equipo.',
    EN_DIAGNOSTICO: '🔬 EN DIAGNÓSTICO TÉCNICO - Responde "OK" para dar seguimiento.',
    ESPERANDO_APROBACION: '⏳ APROBACIÓN PENDIENTE - Responde "VER" para revisar el presupuesto.',
    EN_REPARACION: '🛠️ EN PROCESO DE REPARACIÓN - Responde "OK" para dar seguimiento.',
    LISTO_PARA_ENTREGA: '✅ LISTO PARA ENTREGA EN TALLER - Responde "CONFIRMAR" para coordinar tu entrega.',
    ENTREGADO: '📦 ENTREGADO CON ÉXITO - Agradecemos tu confianza. ¡Que disfrutes tu equipo!',
    RECHAZADO: '❌ REPARACIÓN CANCELADA - Responde "OK" para coordinar la devolución.'
}

// ⏱️ CONSULTA DEL TIEMPO DE ENTREGA VIGENTE EN NEON DB
async function obtenerTiempoEntregaVigente(): Promise<string> {
    try {
        const config = await prisma.configuracionTaller.findUnique({
            where: { id: 'global' }
        })
        return config?.tiempoEntregaActual?.trim() || '1 a 2 días hábiles'
    } catch {
        return '1 a 2 días hábiles'
    }
}

function obtenerAuthGoogle() {
    const credencialesRaw = process.env.GOOGLE_APPLICATION_CREDENTIALS
    if (!credencialesRaw) return null
    try {
        return new google.auth.GoogleAuth({
            credentials: JSON.parse(credencialesRaw),
            scopes: ['https://www.googleapis.com/auth/calendar']
        })
    } catch (e) {
        return null
    }
}

async function agendarEnGoogleCalendar(telefono: string, nombreCliente: string, fechaIso: string, equipo: string) {
    try {
        const auth = obtenerAuthGoogle()
        if (!auth) return null

        const calendar = google.calendar({ version: 'v3', auth })

        const fechaConOffset = fechaIso.includes('-06:00') || fechaIso.includes('Z')
            ? fechaIso
            : `${fechaIso}-06:00`

        const inicioCita = new Date(fechaConOffset)
        const finCita = new Date(inicioCita.getTime() + (15 * 60 * 1000)) // Slot estándar de 15 minutos

        const nuevoEvento = await calendar.events.insert({
            calendarId: CALENDAR_ID,
            requestBody: {
                summary: `🔬 Visita Soltecot - ${nombreCliente} [${telefono}]`,
                description: `Cliente: ${nombreCliente}\nTeléfono: ${telefono}\nEquipo: ${equipo}\nDuración: 15 min\nOrigen: Fijado desde Dashboard Admin`,
                start: { dateTime: inicioCita.toISOString() },
                end: { dateTime: finCita.toISOString() },
            },
        })

        return nuevoEvento.data.id
    } catch (error: any) {
        console.error('🔴 [CALENDAR ERROR TICKETS]:', error.message)
        return null
    }
}

async function enviarMensajeMeta(to: string, texto: string) {
    if (!WHATSAPP_TOKEN || !PHONE_NUMBER_ID) return false

    const cleanPhone = to.replace(/[^0-9]/g, '').slice(-10)
    const toMeta = `52${cleanPhone}`

    try {
        const urlMeta = `https://graph.facebook.com/v20.0/${PHONE_NUMBER_ID}/messages`
        const respuesta = await fetch(urlMeta, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                messaging_product: 'whatsapp',
                recipient_type: 'individual',
                to: toMeta,
                type: 'text',
                text: { body: texto }
            })
        })

        return respuesta.ok
    } catch (err: any) {
        console.error(`🔴 [META FETCH ERROR]:`, err.message || err)
        return false
    }
}

async function enviarPlantillaMeta(
    to: string,
    nombreCliente: string,
    equipo: string,
    folio: string,
    estatusFormateado: string
) {
    if (!WHATSAPP_TOKEN || !PHONE_NUMBER_ID) return false

    const cleanPhone = to.replace(/[^0-9]/g, '').slice(-10)
    if (cleanPhone.length < 10) return false
    const toMeta = `52${cleanPhone}`

    const paramNombre = String(nombreCliente || 'Cliente').trim()
    const paramEquipo = String(equipo || 'Dispositivo').trim()
    const paramFolio = String(folio || 'Sin Folio').trim()

    let paramEstatus = MAPEO_ESTATUS_HUMANO[estatusFormateado] || String(estatusFormateado || 'ACTUALIZADO').trim()

    if (estatusFormateado === 'RECIBIDO') {
        const tiempoEntrega = await obtenerTiempoEntregaVigente()
        paramEstatus = `⚙️ RECIBIDO EN LABORATORIO (Tiempo estimado de entrega: ${tiempoEntrega}) - Responde "ENTERADO" para confirmar la recepción de tu equipo.`
    }

    const idiomasATrobar = ['es_MX', 'es']

    for (const codigoIdioma of idiomasATrobar) {
        try {
            const urlMeta = `https://graph.facebook.com/v20.0/${PHONE_NUMBER_ID}/messages`
            const respuesta = await fetch(urlMeta, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    messaging_product: 'whatsapp',
                    to: toMeta,
                    type: 'template',
                    template: {
                        name: 'soltecot_seguimiento',
                        language: { code: codigoIdioma },
                        components: [
                            {
                                type: 'body',
                                parameters: [
                                    { type: 'text', text: paramNombre },
                                    { type: 'text', text: paramEquipo },
                                    { type: 'text', text: paramFolio },
                                    { type: 'text', text: paramEstatus }
                                ]
                            }
                        ]
                    }
                })
            })

            if (respuesta.ok) {
                try {
                    const clienteDb = await prisma.cliente.findFirst({
                        where: {
                            OR: [
                                { telefono: cleanPhone },
                                { telefono: { endsWith: cleanPhone } }
                            ]
                        }
                    })
                    if (clienteDb) {
                        const textoRegistrado = `🤖 [Plantilla de Estatus Taller Enviada]:\n"Hola ${paramNombre}, te notificamos que el estatus de tu equipo (${paramEquipo}) con folio ${paramFolio} ha sido actualizado a: ${paramEstatus}."`

                        await prisma.mensaje.create({
                            data: {
                                texto: textoRegistrado,
                                origen: 'BOT',
                                clienteId: clienteDb.id
                            }
                        })
                    }
                } catch (errDb) {
                    console.error("🔴 Error guardando historial de plantilla de ticket:", errDb)
                }

                return true
            }
        } catch (err: any) {
            console.error(`🔴 [META TEMPLATE ERROR]:`, err.message || err)
        }
    }

    return false
}

export async function POST(request: Request) {
    try {
        const formData = await request.formData()

        const telefono = formData.get('telefono') as string
        const nombre = formData.get('nombre') as string
        const equipo = formData.get('equipo') as string
        const fallaReportada = formData.get('fallaReportada') as string
        const costoEstimado = formData.get('costoEstimado') as string
        const notasInternas = formData.get('notasInternas') as string
        const files = formData.getAll('files') as File[]

        if (!telefono || !equipo || !fallaReportada) {
            return NextResponse.json({ error: 'Teléfono, equipo y falla son obligatorios' }, { status: 400 })
        }

        const APP_URL = process.env.NEXT_PUBLIC_APP_URL || 'https://soporte.soltecot.com'
        const cleanPhone = telefono.replace(/[^0-9]/g, '').slice(-10)

        let cliente = await prisma.cliente.findFirst({
            where: {
                OR: [
                    { telefono: telefono.trim() },
                    { telefono: cleanPhone }
                ]
            }
        })

        if (!cliente) {
            cliente = await prisma.cliente.create({
                data: {
                    telefono: cleanPhone,
                    nombre: nombre?.trim() || 'Cliente Recepción',
                    atendidoPorBot: true,
                    ultimaActividad: new Date()
                }
            })
        } else {
            await prisma.cliente.update({
                where: { id: cliente.id },
                data: {
                    nombre: nombre && nombre.trim() !== '' && nombre !== 'Cliente Recepción' && nombre !== 'Cliente WhatsApp' ? nombre.trim() : cliente.nombre,
                    atendidoPorBot: true,
                    ultimaActividad: new Date()
                }
            })
        }

        let ticketExistente = await prisma.ticket.findFirst({
            where: {
                clienteId: cliente.id,
                OR: [
                    { estado: 'ESPERANDO_APROBACION' },
                    { numeroOrden: { startsWith: 'LEAD-' } }
                ]
            },
            orderBy: { createdAt: 'desc' }
        })

        let folioAsignado = ''
        let esUnificacion = false

        const obtenerSiguienteFolioOficial = async () => {
            const todosLosTicketsSOL = await prisma.ticket.findMany({
                where: { numeroOrden: { startsWith: 'SOL-' } },
                select: { numeroOrden: true }
            })

            let maxNumero = 1000
            for (const t of todosLosTicketsSOL) {
                const num = parseInt(t.numeroOrden.replace('SOL-', ''), 10)
                if (!isNaN(num) && num > maxNumero) {
                    maxNumero = num
                }
            }
            return `SOL-${maxNumero + 1}`
        }

        if (ticketExistente) {
            esUnificacion = true
            folioAsignado = ticketExistente.numeroOrden.startsWith('LEAD-')
                ? await obtenerSiguienteFolioOficial()
                : ticketExistente.numeroOrden
        } else {
            folioAsignado = await obtenerSiguienteFolioOficial()
        }

        let fileIds: string[] = []
        if (files && files.length > 0) {
            const targetFolderId = await obtenerOCrearCarpetaFolio(folioAsignado)
            const subidasPromises = files.map(async (file, index) => {
                const arrayBuffer = await file.arrayBuffer()
                const buffer = Buffer.from(arrayBuffer)
                const extension = file.name.split('.').pop() || 'jpg'
                const nombreArchivo = `${folioAsignado}_evidencia_${index + 1}_${Date.now()}.${extension}`
                return await subirFotoEvidencia(buffer, nombreArchivo, file.type, targetFolderId)
            })
            const uploadedFileIds = await Promise.all(subidasPromises)
            fileIds = uploadedFileIds.filter((id): id is string => Boolean(id))
        }

        let ticketFinal
        const costoNumerico = costoEstimado ? parseFloat(costoEstimado) : null

        if (ticketExistente) {
            ticketFinal = await prisma.ticket.update({
                where: { id: ticketExistente.id },
                data: {
                    numeroOrden: folioAsignado,
                    equipo: equipo.trim(),
                    fallaReportada: fallaReportada.trim(),
                    costoEstimado: costoNumerico || ticketExistente.costoEstimado,
                    costoReparacion: costoNumerico || ticketExistente.costoReparacion,
                    notasInternas: notasInternas ? `[Ingreso Taller]: ${notasInternas.trim()}` : ticketExistente.notasInternas,
                    estado: 'RECIBIDO',
                    botActivo: true,
                    fotosIngreso: fileIds.length > 0 ? fileIds : ticketExistente.fotosIngreso
                }
            })
        } else {
            ticketFinal = await prisma.ticket.create({
                data: {
                    numeroOrden: folioAsignado,
                    equipo: equipo.trim(),
                    fallaReportada: fallaReportada.trim(),
                    costoEstimado: costoNumerico,
                    costoReparacion: costoNumerico,
                    notasInternas: notasInternas ? notasInternas.trim() : null,
                    clienteId: cliente.id,
                    estado: 'RECIBIDO',
                    botActivo: true,
                    fotosIngreso: fileIds
                }
            })
        }

        const nombreEstetico = cliente.nombre || 'amigo'
        const exitoPlantilla = await enviarPlantillaMeta(
            cliente.telefono,
            nombreEstetico,
            ticketFinal.equipo,
            ticketFinal.numeroOrden,
            'RECIBIDO'
        )

        if (!exitoPlantilla) {
            const tiempoEntrega = await obtenerTiempoEntregaVigente()
            const textoMensaje = `🔬 *SOLTECOT WORKSHOP INFORMA* 🔬\n\nHemos registrado el ingreso de tu equipo a nuestro laboratorio.\n\n🎫 *Folio:* ${ticketFinal.numeroOrden}\n💻 *Dispositivo:* ${ticketFinal.equipo}\n🛠️ *Falla:* ${ticketFinal.fallaReportada}\n📍 *Estatus:* ⚙️ RECIBIDO EN TALLER\n⏳ *Tiempo estimado de entrega:* ${tiempoEntrega}\n\n🌐 *Rastreo en Vivo:*\n👉 ${APP_URL}?folio=${ticketFinal.numeroOrden}`
            await enviarMensajeMeta(cliente.telefono, textoMensaje)
        }

        return NextResponse.json({
            success: true,
            message: esUnificacion ? 'Pre-orden unificada con éxito.' : 'Nueva orden registrada.',
            ticket: ticketFinal
        }, { status: esUnificacion ? 200 : 201 })

    } catch (error: any) {
        console.error("🔴 [POST TICKETS ERROR]:", error.message || error)
        return NextResponse.json({ error: error.message || 'Error en servidor' }, { status: 500 })
    }
}

export async function GET() {
    try {
        const tickets = await prisma.ticket.findMany({
            include: { cliente: true },
            orderBy: { createdAt: 'desc' }
        })
        return NextResponse.json(tickets, { status: 200 })
    } catch (error: any) {
        return NextResponse.json({ error: error.message || 'Error en servidor' }, { status: 500 })
    }
}

export async function PATCH(request: Request) {
    try {
        const body = await request.json()
        const {
            ticketId,
            nuevoEstado,
            costoReparacion,
            notasDiagnostico,
            botActivo,
            telefonoNuevo,
            reenviarNotificacion,
            direccionRecoleccion,
            fechaCita,
            fechaIso,
            fechaAgendada,
            clienteId,
            nuevoNombre,
            apagarAlerta
        } = body

        // ✅ Apagar alerta de "No Leído" al abrir el chat desde el Dashboard
        if (apagarAlerta && clienteId) {
            await prisma.cliente.update({
                where: { id: clienteId },
                data: { tieneMensajesSinLeer: false }
            })
            return NextResponse.json({ success: true, message: 'Alerta apagada' })
        }

        // ✅ Edición rápida de nombre desde ChatPanel
        if (nuevoNombre && clienteId) {
            await prisma.cliente.update({
                where: { id: clienteId },
                data: { nombre: nuevoNombre.trim() }
            })
            return NextResponse.json({ success: true, message: 'Nombre actualizado' })
        }

        if (!ticketId) return NextResponse.json({ error: 'Ticket ID requerido' }, { status: 400 })

        const ticket = await prisma.ticket.findUnique({
            where: { id: ticketId },
            include: { cliente: true }
        })

        if (!ticket) return NextResponse.json({ error: 'Ticket no encontrado' }, { status: 404 })

        // 🛡️ CANDADO DE PRESUPUESTO: Evita enviar "Responde VER" si el monto no está cargado o es 0
        if (nuevoEstado === 'ESPERANDO_APROBACION') {
            const montoEfectivo = costoReparacion !== undefined
                ? parseFloat(String(costoReparacion))
                : Number(ticket.costoReparacion || 0)

            if (!montoEfectivo || isNaN(montoEfectivo) || montoEfectivo <= 0) {
                return NextResponse.json({
                    error: '⚠️ Primero ingresa el monto del presupuesto ($) y pulsa "🚀 Inyectar" antes de cambiar a Aprobación Pendiente.'
                }, { status: 400 })
            }
        }

        let telefonoFinal = ticket.cliente.telefono
        if (telefonoNuevo) {
            const cleanPhone = telefonoNuevo.replace(/[^0-9]/g, '').slice(-10)
            if (cleanPhone.length === 10) {
                await prisma.cliente.update({
                    where: { id: ticket.clienteId },
                    data: { telefono: cleanPhone }
                })
                telefonoFinal = cleanPhone
            }
        }

        const fechaFinalIso = fechaIso || fechaCita || fechaAgendada
        const esRecoleccion = nuevoEstado === 'RECOLECCION'
        const esCitaAgendada = nuevoEstado === 'AGENDADO'
        const esCitaOAgendado = esCitaAgendada || esRecoleccion || Boolean(fechaFinalIso)

        const estadoDbValido = (esCitaAgendada || esRecoleccion) ? 'ESPERANDO_APROBACION' : (nuevoEstado || ticket.estado)
        const botActivoFinal = esCitaOAgendado ? false : (botActivo !== undefined ? botActivo : ticket.botActivo)

        if (botActivoFinal !== undefined) {
            await prisma.cliente.update({
                where: { id: ticket.clienteId },
                data: { atendidoPorBot: botActivoFinal }
            })
        }

        // 📅 1. SINCRONIZACIÓN CON GOOGLE CALENDAR Y CREACIÓN EN TABLA CITA SI SE ESPECIFICÓ FECHA
        if (fechaFinalIso) {
            await agendarEnGoogleCalendar(
                telefonoFinal,
                ticket.cliente.nombre || 'Cliente',
                fechaFinalIso,
                ticket.equipo
            )

            try {
                await prisma.cita.create({
                    data: {
                        telefono: telefonoFinal,
                        nombreCliente: ticket.cliente.nombre || 'Cliente',
                        direccion: direccionRecoleccion || 'Recepción Presencial Caseta Principal',
                        fechaCita: new Date(fechaFinalIso),
                        distanciaKm: 0,
                        coordenadas: '19.68430387588073,-99.15870193124036',
                        tipo: (esRecoleccion ? 'RECOLECCION' : 'ENTREGA') as any,
                        estado: 'PENDIENTE'
                    }
                })
            } catch (errCita: any) {
                console.error('🔴 Error al registrar Cita en Prisma:', errCita.message)
            }
        }

        // 🏷️ 2. INYECCIÓN DE ETIQUETA ISO_DATE EN NOTAS INTERNAS PARA ACTUALIZAR EL BADGE DEL DASHBOARD
        let notasInternasActualizadas = ticket.notasInternas || ''

        if (fechaFinalIso) {
            const tagIso = `[ISO_DATE: ${fechaFinalIso}]`
            if (!notasInternasActualizadas.includes('[ISO_DATE:')) {
                notasInternasActualizadas = `${tagIso} ${notasInternasActualizadas}`.trim()
            } else {
                notasInternasActualizadas = notasInternasActualizadas.replace(/\[ISO_DATE:[^\]]+\]/g, tagIso)
            }
        }

        if (esRecoleccion) {
            const tagRecoleccion = direccionRecoleccion ? `[RECOLECCION: ${direccionRecoleccion}]` : '[RECOLECCION]'
            if (!notasInternasActualizadas.includes('[RECOLECCION]')) {
                notasInternasActualizadas = `${tagRecoleccion} ${notasInternasActualizadas}`.trim()
            }
        } else if (esCitaAgendada) {
            if (!notasInternasActualizadas.includes('[AGENDADO]')) {
                notasInternasActualizadas = `[AGENDADO] ${notasInternasActualizadas}`.trim()
            }
        }

        const ticketActualizado = await prisma.ticket.update({
            where: { id: ticketId },
            data: {
                estado: estadoDbValido,
                notasInternas: notasInternasActualizadas,
                costoReparacion: costoReparacion !== undefined ? (costoReparacion ? parseFloat(costoReparacion) : null) : undefined,
                notasDiagnostico: notasDiagnostico !== undefined ? notasDiagnostico : undefined,
                botActivo: botActivoFinal
            },
            include: { cliente: true }
        })

        // 🚀 DISPARO DE PLANTILLA OFICIAL AL CAMBIAR ESTADO O REENVIAR NOTIFICACIÓN
        const estadoNotificar = nuevoEstado || ticketActualizado.estado
        const estadoCambio = nuevoEstado && nuevoEstado !== ticket.estado

        if (estadoCambio || reenviarNotificacion || telefonoNuevo) {
            await enviarPlantillaMeta(
                telefonoFinal,
                ticketActualizado.cliente.nombre || 'Cliente',
                ticketActualizado.equipo,
                ticketActualizado.numeroOrden,
                estadoNotificar
            )
        }

        return NextResponse.json({ success: true, ticket: ticketActualizado })
    } catch (error: any) {
        console.error('🔴 Error en PATCH /api/tickets:', error.message || error)
        return NextResponse.json({ error: error.message || 'Error en servidor' }, { status: 500 })
    }
}

export async function DELETE(request: Request) {
    try {
        const { searchParams } = new URL(request.url)
        const clienteId = searchParams.get('clienteId')

        if (!clienteId) {
            return NextResponse.json({ error: 'El parámetro clienteId es obligatorio' }, { status: 400 })
        }

        const cliente = await prisma.cliente.findUnique({
            where: { id: clienteId }
        })

        if (!cliente) {
            return NextResponse.json({ error: 'Cliente no encontrado' }, { status: 404 })
        }

        // 🧼 PURGA COMPLETA Y LIMPIA DE Neon DB (Cita, Mensaje, Ticket, Cliente)
        await prisma.$transaction([
            prisma.cita.deleteMany({ where: { telefono: cliente.telefono } }),
            prisma.mensaje.deleteMany({ where: { clienteId: clienteId } }),
            prisma.ticket.deleteMany({ where: { clienteId: clienteId } }),
            prisma.cliente.delete({ where: { id: clienteId } })
        ])

        return NextResponse.json({ success: true, message: 'Prospecto, citas e historial purgados con éxito.' }, { status: 200 })

    } catch (error: any) {
        console.error("🔴 [DELETE TICKETS ERROR]:", error.message || error)
        return NextResponse.json({ error: error.message || 'Error en servidor' }, { status: 500 })
    }
}