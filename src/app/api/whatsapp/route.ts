import { GoogleGenAI } from '@google/genai'
import { google } from 'googleapis'
import { prisma } from '../../../lib/prisma'
import { enviarMensajeWhatsApp } from '../../../lib/whatsapp'
import { obtenerSystemInstructions } from '../../../lib/botPrompts'
import { verificarPromocionEnviosActiva } from '../../../lib/shippingHelper'

export const dynamic = 'force-dynamic'

const SPREADSHEET_ID = '1TKfQ4bB1wLxOP6nUUXzFreILRmbmzD2OhLj5Wdt0Ph4'
const CALENDAR_ID = 'juliolopez@soltecot.com'

const COORDENADAS_LABORATORIO = '19.68430387588073,-99.15870193124036'
const MEMORIA_CHAT = new Map<string, any[]>()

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

// Duración estándar de recepción en caseta: 15 minutos
const DURACION_CITA_MINUTOS = 15

const SLOTS_LUNES_JUEVES = [
    { hhmm: '19:00', etiqueta: '7:00 PM' },
    { hhmm: '19:15', etiqueta: '7:15 PM' },
    { hhmm: '19:30', etiqueta: '7:30 PM' },
    { hhmm: '19:45', etiqueta: '7:45 PM' },
    { hhmm: '20:00', etiqueta: '8:00 PM' },
    { hhmm: '20:15', etiqueta: '8:15 PM' },
    { hhmm: '20:30', etiqueta: '8:30 PM' },
    { hhmm: '20:45', etiqueta: '8:45 PM' }
]

const SLOTS_SABADO = [
    { hhmm: '11:00', etiqueta: '11:00 AM' },
    { hhmm: '11:15', etiqueta: '11:15 AM' },
    { hhmm: '11:30', etiqueta: '11:30 AM' },
    { hhmm: '11:45', etiqueta: '11:45 AM' },
    { hhmm: '12:00', etiqueta: '12:00 PM' },
    { hhmm: '12:15', etiqueta: '12:15 PM' },
    { hhmm: '12:30', etiqueta: '12:30 PM' },
    { hhmm: '12:45', etiqueta: '12:45 PM' },
    { hhmm: '13:00', etiqueta: '1:00 PM' },
    { hhmm: '13:15', etiqueta: '1:15 PM' },
    { hhmm: '13:30', etiqueta: '1:30 PM' },
    { hhmm: '13:45', etiqueta: '1:45 PM' }
]

function obtenerSlotsPorDiaSemana(diaSemana: number) {
    if (diaSemana >= 1 && diaSemana <= 4) return SLOTS_LUNES_JUEVES
    if (diaSemana === 6) return SLOTS_SABADO
    return []
}

function esNombreInvalido(nombre?: string | null): boolean {
    if (!nombre) return true
    const limpio = nombre.trim().toLowerCase()
    return (
        limpio === '' ||
        limpio === 'n/a' ||
        limpio === 'na' ||
        limpio === 'nombre' ||
        limpio === 'desconocido' ||
        limpio === 'cliente whatsapp' ||
        limpio === 'sin nombre' ||
        limpio === 'none' ||
        limpio === 'null' ||
        limpio === 'undefined' ||
        limpio.includes('@')
    )
}

// =========================================================================
// 🔐 FUNCIONES DE UTILERÍA Y AUTENTICACIÓN GOOGLE
// =========================================================================
function obtenerAuthGoogle(scopes: string[]) {
    const credencialesRaw = process.env.GOOGLE_APPLICATION_CREDENTIALS
    if (!credencialesRaw) {
        throw new Error('🔴 [CRÍTICO]: La variable GOOGLE_APPLICATION_CREDENTIALS no está configurada.')
    }
    return new google.auth.GoogleAuth({
        credentials: JSON.parse(credencialesRaw),
        scopes: scopes
    })
}

async function dispararAlertaInmediata(telefono: string, estatus: string, detalles: string) {
    const CHAT_WEBHOOK_URL = process.env.GOOGLE_CHAT_WEBHOOK || '';
    if (!CHAT_WEBHOOK_URL) return;

    try {
        const cliente = await prisma.cliente.findFirst({
            where: {
                OR: [
                    { telefono: telefono },
                    { telefono: { endsWith: telefono.slice(-10) } }
                ]
            }
        });

        let icono = '🟢';
        if (estatus.includes('SOS')) {
            icono = '🚨 Urgente';
        } else if (estatus.includes('MANUAL') || estatus.includes('ATENCION')) {
            icono = '💬 Chat Humano';
        } else if (estatus.includes('REACTIVADO')) {
            icono = '⚡ Cliente Reactivado';
        } else if (estatus === 'AGENDADO') {
            icono = '📅 ¡CITA AGENDADA!';
        } else if (estatus === 'GUIA_PENDIENTE') {
            icono = '📦 ENVÍO PAQUETERÍA';
        } else if (estatus === 'EN_REPARACION') {
            icono = '⚡ Taller';
        }

        const textoAlerta = `${icono} *¡ALERTA SOLTECOT!*\n*Estatus:* ${estatus}\n*Cliente:* ${telefono}\n*Detalles:* ${detalles}\n\n👉 _Responde incluyendo el teléfono para asegurar el tiro, ej: @soltemsg __REACTIVAR__ ${telefono.slice(-10)} __COT_950___`;

        const payload: any = { text: textoAlerta };

        if (cliente?.googleChatThreadId) {
            payload.thread = { name: `spaces/AAQAIpXMCK0/threads/${cliente.googleChatThreadId}` };
        }

        let respuestaGoogle = await fetch(CHAT_WEBHOOK_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json; charset=UTF-8' },
            body: JSON.stringify(payload)
        });

        if (!respuestaGoogle.ok) {
            respuestaGoogle = await fetch(CHAT_WEBHOOK_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json; charset=UTF-8' },
                body: JSON.stringify({ text: textoAlerta })
            });
        }

        if (respuestaGoogle.ok) {
            const datosRespuesta = await respuestaGoogle.json();
            const threadNameFull = datosRespuesta?.thread?.name;

            if (threadNameFull) {
                const threadIdCorto = threadNameFull.split('/').pop();
                if (threadIdCorto && cliente) {
                    await prisma.cliente.update({
                        where: { id: cliente.id },
                        data: { googleChatThreadId: threadIdCorto }
                    });
                }
            }
        }
    } catch (error: any) {
        console.error('🔴 Error Crítico en dispararAlertaInmediata:', error.message)
    }
}

async function registrarEnPrismaDB(telefono: string, nombre: string, mensaje: string, respuesta: string) {
    try {
        const nombreSeguro = !esNombreInvalido(nombre) ? nombre.trim() : undefined
        return await prisma.cliente.upsert({
            where: { telefono: telefono },
            update: {
                nombre: nombreSeguro,
                ultimaActividad: new Date()
            },
            create: {
                telefono: telefono,
                nombre: nombreSeguro || 'Cliente WhatsApp',
                ultimaActividad: new Date()
            }
        })
    } catch (error: any) {
        console.error('🔴 [PRISMA ERROR]:', error.message)
        return null
    }
}

async function registrarCitaEnPrismaDB(
    telefono: string,
    nombreCliente: string,
    direccion: string,
    fechaIso: string,
    distancia: number,
    tipo: string
) {
    try {
        const citaExistente = await prisma.cita.findFirst({
            where: {
                telefono: telefono,
                estado: 'PENDIENTE',
                fechaCita: { gte: new Date() }
            },
            orderBy: { createdAt: 'desc' }
        })

        if (citaExistente) {
            await prisma.cita.update({
                where: { id: citaExistente.id },
                data: {
                    nombreCliente: !esNombreInvalido(nombreCliente) ? nombreCliente : citaExistente.nombreCliente,
                    direccion,
                    fechaCita: new Date(fechaIso)
                }
            })
            return
        }

        await prisma.cita.create({
            data: {
                telefono: telefono,
                nombreCliente: !esNombreInvalido(nombreCliente) ? nombreCliente : 'Cliente WhatsApp',
                direccion: direccion,
                fechaCita: new Date(fechaIso),
                distanciaKm: distancia,
                coordenadas: COORDENADAS_LABORATORIO,
                tipo: tipo as any,
                estado: 'PENDIENTE'
            }
        })
    } catch (error: any) {
        console.error('🔴 [PRISMA ERROR CITA]:', error.message)
    }
}

async function registrarHistorialEnHoja1(telefono: string, mensaje: string, respuesta: string, status: string, nombre: string, dispositivo: string, falla: string) {
    try {
        const auth = obtenerAuthGoogle(['https://www.googleapis.com/auth/spreadsheets'])
        const sheets = google.sheets({ version: 'v4', auth })
        const fechaActual = new Date().toLocaleString('es-MX', { timeZone: 'America/Mexico_City' })

        const mensajeLimpio = String(mensaje || '').replace(/[\r\n]+/g, ' ').trim()
        const respuestaLimpia = String(respuesta || '').replace(/[\r\n]+/g, ' ').trim()
        const fallaLimpia = String(falla || '').replace(/[\r\n]+/g, ' ').trim()

        const valoresFila = [fechaActual, telefono, mensajeLimpio, respuestaLimpia, status, nombre, dispositivo, fallaLimpia]

        const respuestaHoja = await sheets.spreadsheets.values.get({
            spreadsheetId: SPREADSHEET_ID,
            range: "'Hoja 1'!A:H"
        })

        const filasExistentes = respuestaHoja.data.values || []
        const filasConDatos = filasExistentes.filter(row => row && row.length > 0 && String(row[0] || '').trim() !== '')
        const numeroFilaDestino = filasConDatos.length + 1

        await sheets.spreadsheets.values.update({
            spreadsheetId: SPREADSHEET_ID,
            range: `'Hoja 1'!A${numeroFilaDestino}:H${numeroFilaDestino}`,
            valueInputOption: 'RAW',
            requestBody: { values: [valoresFila] }
        })
    } catch (error: any) {
        console.error('🔴 [ERROR CRÍTICO HOJA 1 SHEETS]:', error.message)
    }
}

async function registrarFinanzasEnFacturacion(
    folio: string, telefono: string, nombre: string, tipoSoporte: string, dispositivoFalla: string, status: string,
    reqFactura: string, rfc: string, nombreFiscal: string, cp: string, regimen: string, usoCfdi: string, correo: string,
    montoNeto: string, iva: string, totalCobrado: string, estatusSat: string
) {
    try {
        const auth = obtenerAuthGoogle(['https://www.googleapis.com/auth/spreadsheets'])
        const sheets = google.sheets({ version: 'v4', auth })
        const fechaActual = new Date().toLocaleString('es-MX', { timeZone: 'America/Mexico_City' })

        const respuestaSábana = await sheets.spreadsheets.values.get({
            spreadsheetId: SPREADSHEET_ID,
            range: "'Facturación'!A:S"
        })

        const filasExistentes = respuestaSábana.data.values || []
        let numeroDeFilaDestino = -1
        let filaVieja: string[] = []

        for (let i = 0; i < filasExistentes.length; i++) {
            const rowFolio = filasExistentes[i][0]
            const rowTelefono = filasExistentes[i][3]

            if (folio === 'SOL-REM-PENDIENTE' || folio.startsWith('LEAD-')) {
                if ((rowFolio === folio || rowFolio === 'SOL-REM-PENDIENTE' || rowFolio.startsWith('LEAD-')) && rowTelefono === telefono) {
                    numeroDeFilaDestino = i + 1
                    filaVieja = filasExistentes[i]
                    break
                }
            } else {
                if (rowFolio === folio) {
                    numeroDeFilaDestino = i + 1
                    filaVieja = filasExistentes[i]
                    break
                }
            }
        }

        if (numeroDeFilaDestino !== -1 && filaVieja.length > 0) {
            const nombreFinal = (nombre === 'Cliente WhatsApp' && filaVieja[2]) ? filaVieja[2] : nombre;
            const soporteFinal = (tipoSoporte === 'Remoto' && filaVieja[4]) ? filaVieja[4] : tipoSoporte;
            const fallaFinal = (dispositivoFalla.includes('Soporte General') && filaVieja[5]) ? filaVieja[5] : dispositivoFalla;
            const statusFinal = status;
            const facturaFinal = (reqFactura === 'NO' && filaVieja[7] === 'SI') ? 'SI' : reqFactura;

            const rfcFinal = (!rfc && filaVieja[8]) ? filaVieja[8] : rfc;
            const nombreFiscalFinal = (!nombreFiscal && filaVieja[9]) ? filaVieja[9] : nombreFiscal;
            const cpFinal = (!cp && filaVieja[10]) ? filaVieja[10] : cp;
            const regimenFinal = (!regimen && filaVieja[11]) ? filaVieja[11] : regimen;
            const usoFinal = (!usoCfdi && filaVieja[12]) ? filaVieja[12] : usoCfdi;
            const correoFinal = (!correo && filaVieja[13]) ? filaVieja[13] : correo;

            const netoFinal = (montoNeto === 'Pendiente' && filaVieja[14]) ? filaVieja[14] : montoNeto;
            const ivaFinal = (iva === 'Pendiente' && filaVieja[15]) ? filaVieja[15] : iva;
            const totalFinal = (totalCobrado === 'Por cotizar' && filaVieja[16]) ? filaVieja[16] : totalCobrado;
            const satFinal = (estatusSat === 'NO REQUIERE' && filaVieja[17] === 'PENDIENTE TIMBRADO') ? 'PENDIENTE TIMBRADO' : estatusSat;

            const valoresCombinados = [
                folio, fechaActual, nombreFinal, telefono, soporteFinal, fallaFinal, statusFinal,
                facturaFinal, rfcFinal, nombreFiscalFinal, cpFinal, regimenFinal, usoFinal, correoFinal,
                netoFinal, ivaFinal, totalFinal, satFinal, ""
            ]

            await sheets.spreadsheets.values.update({
                spreadsheetId: SPREADSHEET_ID,
                range: `'Facturación'!A${numeroDeFilaDestino}:S${numeroDeFilaDestino}`,
                valueInputOption: 'USER_ENTERED',
                requestBody: { values: [valoresCombinados] }
            })
        } else {
            const valoresFila = [
                folio, fechaActual, nombre, telefono, tipoSoporte, dispositivoFalla, status,
                reqFactura, rfc, nombreFiscal, cp, regimen, usoCfdi, correo, montoNeto, iva, totalCobrado, estatusSat, ""
            ]
            await sheets.spreadsheets.values.append({
                spreadsheetId: SPREADSHEET_ID, range: "'Facturación'!A:S",
                valueInputOption: 'USER_ENTERED', requestBody: { values: [valoresFila] }
            })
        }
    } catch (error: any) {
        console.error('🔴 Error Sheets Facturación Avanzada:', error.message)
    }
}

// =========================================================================
// 📅 LECTURA PREVIA DE GOOGLE CALENDAR (PARA DETECTAR SLOTS DE 15 MIN OCUPADOS)
// =========================================================================
async function obtenerEventosOcupadosCalendar(fechaInicio: Date, fechaFin: Date) {
    try {
        const auth = obtenerAuthGoogle(['https://www.googleapis.com/auth/calendar.readonly'])
        const calendar = google.calendar({ version: 'v3', auth })

        const res = await calendar.events.list({
            calendarId: CALENDAR_ID,
            timeMin: fechaInicio.toISOString(),
            timeMax: fechaFin.toISOString(),
            singleEvents: true,
            orderBy: 'startTime'
        })

        return (res.data.items || [])
            .filter(ev => ev.status !== 'cancelled' && ev.start?.dateTime && ev.end?.dateTime)
            .map(ev => ({
                startMs: new Date(ev.start!.dateTime!).getTime(),
                endMs: new Date(ev.end!.dateTime!).getTime(),
                summary: ev.summary || ''
            }))
    } catch (err) {
        console.error('⚠️ No se pudieron leer eventos previos de Calendar:', err)
        return []
    }
}

async function procesarCitaEnCalendar(
    telefono: string,
    nombreCliente: string,
    fechaIso: string,
    mensajeCliente: string,
    rangosBloqueados: { inicioIso: string; finIso: string; motivo: string }[] = []
) {
    try {
        // 🛡️ ESCUDO CONTRA DÍAS BLOQUEADOS EN NEON DB
        const fechaSoloDia = fechaIso.split('T')[0]
        const caeEnBloqueo = rangosBloqueados.some(
            r => fechaSoloDia >= r.inicioIso && fechaSoloDia <= r.finIso
        )
        if (caeEnBloqueo) {
            return { exitoso: false, motivo: 'bloqueado' }
        }

        const auth = obtenerAuthGoogle(['https://www.googleapis.com/auth/calendar'])
        const calendar = google.calendar({ version: 'v3', auth })

        const fechaConOffset = fechaIso.includes('-06:00') || fechaIso.includes('Z')
            ? fechaIso
            : `${fechaIso}-06:00`

        let inicioCita = new Date(fechaConOffset)
        let finCita = new Date(inicioCita.getTime() + (DURACION_CITA_MINUTOS * 60 * 1000))
        let fechaIsoFinal = fechaIso
        let autoReubicada = false

        // Verificar disponibilidad exacta en ese bloque de 15 minutos
        const listaEventos = await calendar.events.list({
            calendarId: CALENDAR_ID,
            timeMin: inicioCita.toISOString(),
            timeMax: finCita.toISOString(),
            singleEvents: true,
        })

        const eventosChoque = (listaEventos.data.items || []).filter(e => e.status !== 'cancelled')

        if (eventosChoque.length > 0) {
            const yaAgendadoPorMismoCliente = eventosChoque.some(evento => evento.summary?.includes(`[${telefono}]`))
            if (yaAgendadoPorMismoCliente) {
                return {
                    exitoso: true,
                    eventId: eventosChoque[0].id,
                    yaExistia: true,
                    fechaIsoFinal,
                    autoReubicada: false
                }
            }

            // 🔄 AUTO-REUBICACIÓN AL SIGUIENTE SLOT DE 15 MIN DEL MISMO DÍA (SIN ESCALAR A HUMANO)
            const diaPrueba = new Date(`${fechaSoloDia}T12:00:00`)
            const slotsDelDia = obtenerSlotsPorDiaSemana(diaPrueba.getDay())
            const horaPedida = fechaIso.split('T')[1]?.slice(0, 5) || ''

            const eventosDia = await obtenerEventosOcupadosCalendar(
                new Date(`${fechaSoloDia}T00:00:00-06:00`),
                new Date(`${fechaSoloDia}T23:59:59-06:00`)
            )

            const slotAlternativo = slotsDelDia.find(s => {
                if (s.hhmm <= horaPedida) return false
                const sStart = new Date(`${fechaSoloDia}T${s.hhmm}:00-06:00`).getTime()
                const sEnd = sStart + DURACION_CITA_MINUTOS * 60 * 1000
                const ocupado = eventosDia.some(ev => sStart < ev.endMs && sEnd > ev.startMs)
                return !ocupado
            })

            if (!slotAlternativo) {
                return { exitoso: false, motivo: 'dia_lleno' }
            }

            fechaIsoFinal = `${fechaSoloDia}T${slotAlternativo.hhmm}:00`
            inicioCita = new Date(`${fechaIsoFinal}-06:00`)
            finCita = new Date(inicioCita.getTime() + DURACION_CITA_MINUTOS * 60 * 1000)
            autoReubicada = true
        }

        // 🔄 REAGENDAMIENTO LIMPIO: Si el mismo cliente ya tenía una cita futura en otro horario, la movemos
        const citasFuturasCliente = await calendar.events.list({
            calendarId: CALENDAR_ID,
            timeMin: new Date().toISOString(),
            q: `[${telefono}]`,
            singleEvents: true
        })

        const eventoPrevio = citasFuturasCliente.data.items?.find(
            e => e.status !== 'cancelled' && e.summary?.includes(`[${telefono}]`)
        )
        const etiquetaNombre = !esNombreInvalido(nombreCliente) ? nombreCliente : 'Cliente WhatsApp'
        const tituloEvento = `🔬 Visita Soltecot - ${etiquetaNombre} [${telefono}]`

        if (eventoPrevio?.id) {
            const actualizado = await calendar.events.patch({
                calendarId: CALENDAR_ID,
                eventId: eventoPrevio.id,
                requestBody: {
                    summary: tituloEvento,
                    description: `Cliente: ${etiquetaNombre}\nContacto: ${telefono}\nDuración: 15 min\nReagendado: ${mensajeCliente}`,
                    start: { dateTime: inicioCita.toISOString() },
                    end: { dateTime: finCita.toISOString() },
                }
            })
            return {
                exitoso: true,
                eventId: actualizado.data.id,
                yaExistia: false,
                reagendada: true,
                autoReubicada,
                fechaIsoFinal
            }
        }

        const nuevoEvento = await calendar.events.insert({
            calendarId: CALENDAR_ID,
            requestBody: {
                summary: tituloEvento,
                description: `Cliente: ${etiquetaNombre}\nContacto: ${telefono}\nDuración: 15 min\nSolicitud: ${mensajeCliente}`,
                start: { dateTime: inicioCita.toISOString() },
                end: { dateTime: finCita.toISOString() },
            },
        })
        return {
            exitoso: true,
            eventId: nuevoEvento.data.id,
            yaExistia: false,
            reagendada: false,
            autoReubicada,
            fechaIsoFinal
        }
    } catch (error: any) {
        return { exitoso: false, motivo: 'error' }
    }
}

async function ejecutarLogicaIA(mensajeCliente: string, numeroCliente: string) {
    const textoNormalizado = mensajeCliente.trim().toLowerCase()
    const textoSinAcentos = textoNormalizado.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    const telefonoLimpio = numeroCliente.replace(/[^0-9]/g, '')
    const telefono10Digitos = telefonoLimpio.slice(-10)

    let memoriaB2B = MEMORIA_CHAT.get(`B2B_${numeroCliente}`) || [];
    const esPrimerMensajeB2B = textoSinAcentos.includes('poliza corporativa') || textoSinAcentos.includes('poliza') || textoSinAcentos.includes('pyme');
    const yaEstaEnConversacionB2B = memoriaB2B.length > 0;

    if (esPrimerMensajeB2B || yaEstaEnConversacionB2B) {
        if (esPrimerMensajeB2B) memoriaB2B = [];

        memoriaB2B.push({ role: 'user', parts: [{ text: mensajeCliente }] });
        if (memoriaB2B.length > 8) memoriaB2B = memoriaB2B.slice(-8);

        try {
            const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_GENERATIVE_AI_API_KEY || '';
            const aiB2B = new GoogleGenAI({ apiKey });
            const fechaHoyB2B = new Date().toLocaleDateString('es-MX', {
                timeZone: 'America/Mexico_City',
                weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'
            });

            const responseB2B = await aiB2B.models.generateContent({
                model: 'gemini-2.5-flash',
                contents: memoriaB2B,
                config: {
                    thinkingConfig: { thinkingBudget: 0 },
                    systemInstruction: `Eres el Asistente Comercial de IA de Soltec B2B en WhatsApp. Tu único objetivo es calificar de manera ejecutiva a encargados de PYMEs para agendar una sesión de consultoría técnica en Google Meet con el Ingeniero Julio. 
                    📅 HOY ES: ${fechaHoyB2B}.
                    Recopila con mucha amabilidad pero de forma directa: Nombre Completo del contacto, Nombre de la Empresa y la Cantidad aproximada de equipos informáticos a cubrir.
                    Enlace oficial de la agenda corporativa: https://calendar.app.google/fWjMnrSUUC5cB3BJA 
                    ⚠️ OBLIGATORIO: En el preciso instante en que le proporciones el link de la agenda, DEBES concatenar al final del mensaje de forma estricta y literal la siguiente etiqueta estructurada: [DATA_LEAD_B2B]:Nombre Completo|Nombre Empresa|CantidadEquipos`
                }
            });

            const respuestaRawB2B = responseB2B.text || '';
            const matchDataB2B = respuestaRawB2B.match(/\[DATA_LEAD_B2B\]:\s*([^\n\r]+)/i);
            let respuestaWhatsAppB2B = respuestaRawB2B
                .replace(/^THOUGHT[\s\S]*?(?=\n\n[¡¿A-Z0-9*])/i, '')
                .replace(/\[DATA_LEAD_B2B\]:[^\n]*/gi, '')
                .trim();

            if (matchDataB2B) {
                const camposB2B = matchDataB2B[1].split('|');
                const nombreB2B = camposB2B[0]?.trim() || 'Contacto PYME';
                const empresaB2B = camposB2B[1]?.trim() || 'Empresa';
                const equiposB2B = camposB2B[2]?.trim() || 'No especificado';
                const servicioDetectado = calcularServicioDeMensaje(textoSinAcentos);

                await registrarAnaliticaB2BEnSheets(telefono10Digitos, nombreB2B, empresaB2B, equiposB2B, servicioDetectado, 'NUEVO');

                const emailVirtualB2B = `${telefono10Digitos}@soltecot-whatsapp.local`;
                const leadExistente = await prisma.leadB2B.findFirst({ where: { email: emailVirtualB2B } });

                if (leadExistente) {
                    await prisma.leadB2B.update({
                        where: { id: leadExistente.id },
                        data: { nombre: nombreB2B, empresa: empresaB2B, mensaje: `Equipos: ${equiposB2B}. Canalizado a Google Meet.`, estado: 'NUEVO' }
                    });
                } else {
                    await prisma.leadB2B.create({
                        data: { nombre: nombreB2B, email: emailVirtualB2B, empresa: empresaB2B, mensaje: `Equipos: ${equiposB2B}. Canalizado a Google Meet.`, estado: 'NUEVO' }
                    });
                }

                await dispararAlertaInmediata(
                    telefono10Digitos,
                    '💼 NUEVO LEAD B2B',
                    `Prospecto corporativo calificado: *${nombreB2B}* de la empresa *"${empresaB2B}"* (${equiposB2B} equipos). Servicio interesado: ${servicioDetectado}.`
                );

                await prisma.cliente.upsert({
                    where: { telefono: telefono10Digitos },
                    update: {
                        atendidoPorBot: false,
                        ultimaActividad: new Date(),
                        tieneMensajesSinLeer: true
                    },
                    create: {
                        telefono: telefono10Digitos,
                        nombre: nombreB2B,
                        atendidoPorBot: false,
                        ultimaActividad: new Date(),
                        tieneMensajesSinLeer: true
                    }
                });
            }

            memoriaB2B.push({ role: 'model', parts: [{ text: respuestaWhatsAppB2B }] });
            MEMORIA_CHAT.set(`B2B_${numeroCliente}`, memoriaB2B);
            await enviarMensajeWhatsApp(numeroCliente, respuestaWhatsAppB2B);
            return;
        } catch (errorB2B) {
            console.error('🔴 Error crítico en módulo B2B:', errorB2B);
            return;
        }
    }

    let ticketMasReciente: any = null
    let clientePrisma: any = null

    try {
        clientePrisma = await prisma.cliente.findFirst({
            where: {
                OR: [
                    { telefono: numeroCliente },
                    { telefono: telefonoLimpio },
                    { telefono: telefono10Digitos }
                ]
            },
            include: { tickets: { orderBy: { createdAt: 'desc' }, take: 1 } }
        })

        ticketMasReciente = clientePrisma?.tickets[0]

        if (clientePrisma && clientePrisma.atendidoPorBot === false) {
            console.log(`👤 [HUMAN TAKEOVER]: El bot está silenciado para el cliente ${telefono10Digitos}.`);
            return;
        }

        const regexCodigoRemoto = /\b\d{4}\s?\d{4}\s?\d{4}\b|\b\d{12}\b/
        if (regexCodigoRemoto.test(textoNormalizado)) {
            const codigoEncontrado = mensajeCliente.match(regexCodigoRemoto)![0].replace(/\s/g, '')

            const clienteExpress = await prisma.cliente.upsert({
                where: { telefono: telefono10Digitos },
                update: { atendidoPorBot: false, ultimaActividad: new Date(), tieneMensajesSinLeer: true },
                create: { telefono: telefono10Digitos, nombre: 'Cliente WhatsApp', atendidoPorBot: false, ultimaActividad: new Date(), tieneMensajesSinLeer: true }
            })

            let clienteIdParaTicket = clienteExpress.id
            let nombreClienteEstetico = !esNombreInvalido(clienteExpress.nombre)
                ? clienteExpress.nombre : 'Cliente WhatsApp'

            let ticketActivo = ticketMasReciente
            if (!ticketActivo || ticketActivo.estado === 'ENTREGADO' || ticketActivo.estado === 'RECHAZADO') {
                const ultimoTicketGlobal = await prisma.ticket.findFirst({ orderBy: { createdAt: 'desc' }, select: { numeroOrden: true } })
                let nuevoFolio = 'SOL-1001'
                if (ultimoTicketGlobal?.numeroOrden) {
                    nuevoFolio = `SOL-${parseInt(ultimoTicketGlobal.numeroOrden.split('-')[1]) + 1}`
                }

                ticketActivo = await prisma.ticket.create({
                    data: {
                        numeroOrden: nuevoFolio, equipo: 'Soporte Técnico Remoto', fallaReportada: 'Instalación de Software / Optimización Express',
                        clienteId: clienteIdParaTicket!, estado: 'EN_REPARACION', notasInternas: `[SESIÓN REMOTA ACTIVA] Código: ${codigoEncontrado}`
                    }
                })
            } else {
                ticketActivo = await prisma.ticket.update({
                    where: { id: ticketActivo.id },
                    data: { estado: 'EN_REPARACION', notasInternas: `[SESIÓN REMOTA ACTIVA] Código: ${codigoEncontrado}` }
                })
            }

            const mensajeConexion = `⚡ *SISTEMA SOLTECOT REMOTO* ⚡\n\n¡Código de acceso recibido con éxito!\n\n🎫 *Folio Asignado:* ${ticketActivo.numeroOrden}\n🔬 *Estatus en Taller:* EN REPARACIÓN\n\nEl Ingeniero Julio ha recibido la alerta en el Centro de Control y se conectará a tu equipo en un lapso de *15 a 30 minutos* vía *Google Remote Desktop*.\n\n💻 *Por favor, deja tu computadora encendida y no cierres la ventana del navegador.*`

            await enviarMensajeWhatsApp(numeroCliente, mensajeConexion)

            await dispararAlertaInmediata(
                telefono10Digitos,
                'EN_REPARACION',
                `🖥️ [SOPORTE REMOTO] ¡Código Recibido de ${nombreClienteEstetico}! 🔑 Código: ${codigoEncontrado}. Orden: ${ticketActivo.numeroOrden}. ¡Entra a conectarte!`
            )

            let historialLocal = MEMORIA_CHAT.get(numeroCliente) || []
            historialLocal.push({ role: 'user', parts: [{ text: mensajeCliente }] })
            historialLocal.push({ role: 'model', parts: [{ text: mensajeConexion }] })
            if (historialLocal.length > 12) historialLocal = historialLocal.slice(-12)
            MEMORIA_CHAT.set(numeroCliente, historialLocal)

            await registrarFinanzasEnFacturacion(
                ticketActivo.numeroOrden, telefono10Digitos, nombreClienteEstetico, 'Remoto',
                'Soporte Técnico Remoto / Express', 'EN_REPARACION', 'NO', '', '', '', '', '', '',
                '361.21', '57.79', '419.00', 'NO REQUIERE'
            )

            await registrarHistorialEnHoja1(telefono10Digitos, mensajeCliente, mensajeConexion, 'EN_REPARACION', nombreClienteEstetico, 'Soporte Remoto', 'Código de Acceso')
            return
        }

        if (ticketMasReciente && ticketMasReciente.estado === 'ESPERANDO_APROBACION') {
            if (textoNormalizado === 'aceptar' || textoNormalizado === 'acepto' || textoNormalizado === 'autorizar') {
                await prisma.ticket.update({ where: { id: ticketMasReciente.id }, data: { estado: 'EN_REPARACION' } })
                const anticipo = (ticketMasReciente.costoReparacion || 0) * 0.50
                const mensajeAceptacion = `✨ *¡Excelente decisión!* ✨\n\nHemos registrado tu autorización para proceder con la reparación de tu *${ticketMasReciente.equipo}* (Orden: ${ticketMasReciente.numeroOrden}).\n\n💳 *Instrucciones de Prepago (50%):*\nPara activar las órdenes de refacciones y asignarle prioridad en el banco de trabajo, es necesario realizar el depósito del anticipo reglamentario:\n👉 *Monto del Anticipo:* $${anticipo.toFixed(2)} MXN\n\n🏦 *Datos Bancarios Oficiales:* \n*Banco:* BBVA\n*Cuenta CLABE:* 0121 8001 2345 6789 01\n*Beneficiario:* Solutions & Technology On Time\n*Concepto/Referencia:* ${ticketMasReciente.numeroOrden}\n\n🙏 Una vez realizado el movimiento, por favor compártenos el comprobante por aquí para validar tu pago y arrancar el microscopio de inmediato. 🔬`
                await enviarMensajeWhatsApp(numeroCliente, mensajeAceptacion)
                await dispararAlertaInmediata(telefono10Digitos, 'EN_REPARACION', `✅ ¡Presupuesto Aceptado! Orden ${ticketMasReciente.numeroOrden}. Anticipo: $${anticipo}`)
                return
            }

            if (textoNormalizado === 'rechazar' || textoNormalizado === 'rechazo' || textoNormalizado === 'cancelar') {
                await prisma.ticket.update({ where: { id: ticketMasReciente.id }, data: { estado: 'RECHAZADO' } })
                const mensajeRechazo = `⚙️ *SOLTECOT INFORMA* ⚙️\n\nHemos registrado el rechazo del presupuesto para la orden *${ticketMasReciente.numeroOrden}*.\n\n📦 *Próximos Pasos:*\nLa reparación no procederá. Nuestro equipo técnico reensamblará tu *${ticketMasReciente.equipo}* para dejarlo en las mismas condiciones mecánicas en que ingresó. Te notificaremos en cuanto esté listo para que pases a recogerlo a nuestras instalaciones.\n\n¡Gracias por tu confianza y tiempo! 🔬`
                await enviarMensajeWhatsApp(numeroCliente, mensajeRechazo)
                await dispararAlertaInmediata(telefono10Digitos, 'RECHAZADO', `❌ Presupuesto Cancelado. La orden ${ticketMasReciente.numeroOrden} regresa a ensamblaje de devolución.`)
                return
            }
        }
    } catch (dbError: any) {
        console.error('🔴 Error al validar escudos en el webhook:', dbError.message)
    }

    let historial = MEMORIA_CHAT.get(numeroCliente) || []

    if (historial.length === 0 && clientePrisma) {
        try {
            const mensajesAnteriores = await prisma.mensaje.findMany({
                where: { clienteId: clientePrisma.id },
                orderBy: { createdAt: 'desc' },
                take: 12
            });

            if (mensajesAnteriores.length > 0) {
                const mensajesCronologicos = mensajesAnteriores.reverse();

                historial = mensajesCronologicos.map((msg: any) => ({
                    role: msg.origen === 'BOT' ? 'model' : 'user',
                    parts: [{ text: msg.texto }]
                }));
            }
        } catch (errorDb) {
            console.error('🔴 Error recuperando historial de Neon:', errorDb);
        }

        if (historial.length === 0 && ticketMasReciente && ticketMasReciente.estado === 'ESPERANDO_APROBACION') {
            historial.push({ role: 'user', parts: [{ text: 'Continuar con mi orden anterior' }] });
            historial.push({
                role: 'model',
                parts: [{ text: `¡Hola de nuevo! Ya tengo lista la cotización autorizada por el Ingeniero Julio por un total de $${ticketMasReciente.costoReparacion} MXN. Para proceder, ¿te gustaría agendar una visita presencial a nuestro laboratorio o prefieres cotizar el envío por paquetería?` }]
            });
        }
    }

    const tieneHandoffPrevio = historial.some(h =>
        h.parts?.some((p: any) => p.text?.includes('__TRANSFERIR_HUMANO__'))
    )

    if (tieneHandoffPrevio) {
        historial = []
    }
    historial.push({ role: 'user', parts: [{ text: mensajeCliente }] })
    if (historial.length > 14) historial = historial.slice(-14)

    const esPreventaActiva = ticketMasReciente && ticketMasReciente.estado === 'ESPERANDO_APROBACION';
    const folioOrden = esPreventaActiva ? ticketMasReciente.numeroOrden : 'SOL-REM-PENDIENTE';
    const equipoRegistro = esPreventaActiva ? ticketMasReciente.equipo : 'No especificado';
    const fallaRegistro = esPreventaActiva ? ticketMasReciente.fallaReportada : 'No especificada';
    const costoPactado = (esPreventaActiva && ticketMasReciente.costoReparacion)
        ? `$${ticketMasReciente.costoReparacion} MXN` : 'Por cotizar';

    // =========================================================================
    // 📅 CÁLCULO EXACTO DE AGENDA EN TIEMPO REAL (SLOTS DE 15 MIN + GOOGLE CALENDAR + NEON DB)
    // =========================================================================
    const ahoraMxStr = new Date().toLocaleString('en-US', { timeZone: 'America/Mexico_City' });
    const hoyMx = new Date(ahoraMxStr);
    const fechaHoyString = hoyMx.toLocaleDateString('es-MX', {
        weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'
    });

    const formatIsoLocal = (d: Date) => {
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    };

    const hoyIso = formatIsoLocal(hoyMx);
    const rangosBloqueados: { inicioIso: string; finIso: string; motivo: string }[] = [];

    try {
        const prismaAny = prisma as any;
        const bloqueos = await prismaAny.bloqueoAgenda?.findMany({
            orderBy: { fechaInicio: 'asc' }
        }) ?? [];

        for (const b of bloqueos) {
            const iniStr = new Date(b.fechaInicio).toISOString().split('T')[0];
            const finStr = new Date(b.fechaFin).toISOString().split('T')[0];
            if (finStr >= hoyIso) {
                rangosBloqueados.push({
                    inicioIso: iniStr,
                    finIso: finStr,
                    motivo: b.motivo || 'Fuera de laboratorio / Actividades externas'
                });
            }
        }
    } catch (errBloqueos) {
        console.error('🔴 Error leyendo bloqueos de agenda:', errBloqueos);
    }

    const estaBloqueadoIso = (isoDate: string) => {
        return rangosBloqueados.some(r => isoDate >= r.inicioIso && isoDate <= r.finIso);
    };

    // Leemos los eventos ya ocupados en Google Calendar de los próximos 30 días
    const finRangoCalendar = new Date(hoyMx.getTime() + 30 * 24 * 60 * 60 * 1000);
    const eventosOcupados = await obtenerEventosOcupadosCalendar(new Date(), finRangoCalendar);

    // Calculamos los próximos 12 días hábiles reales con sus huecos exactos de 15 minutos
    const diasDisponiblesReales: string[] = [];
    const cursorDia = new Date(hoyMx);
    cursorDia.setDate(cursorDia.getDate() + 1); // A partir de mañana

    for (let i = 0; i < 45 && diasDisponiblesReales.length < 12; i++) {
        const diaSemana = cursorDia.getDay(); // 0=Dom, 1=Lun, 2=Mar, 3=Mié, 4=Jue, 5=Vie, 6=Sáb
        const isoActual = formatIsoLocal(cursorDia);
        const slotsBase = obtenerSlotsPorDiaSemana(diaSemana);

        if (slotsBase.length > 0 && !estaBloqueadoIso(isoActual)) {
            const slotsLibres = slotsBase.filter(slot => {
                const slotInicioMs = new Date(`${isoActual}T${slot.hhmm}:00-06:00`).getTime();
                const slotFinMs = slotInicioMs + DURACION_CITA_MINUTOS * 60 * 1000;
                const hayChoque = eventosOcupados.some(
                    ev => slotInicioMs < ev.endMs && slotFinMs > ev.startMs
                );
                return !hayChoque;
            });

            if (slotsLibres.length > 0) {
                const nombreFecha = cursorDia.toLocaleDateString('es-MX', {
                    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
                });
                const listaHoras = slotsLibres.map(s => `${s.etiqueta} [${isoActual}T${s.hhmm}:00]`).join(', ');
                diasDisponiblesReales.push(`• ${nombreFecha}:\n  LIBRES: ${listaHoras}`);
            }
        }
        cursorDia.setDate(cursorDia.getDate() + 1);
    }

    const bloqueBloqueosTexto = rangosBloqueados.length > 0
        ? `🚨 DÍAS CERRADOS / BLOQUEADOS EN SISTEMA (PROHIBIDO AGENDAR AQUÍ):\n${rangosBloqueados.map(r => {
            const dIni = new Date(`${r.inicioIso}T12:00:00`).toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
            const dFin = new Date(`${r.finIso}T12:00:00`).toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
            return `• Del ${dIni} al ${dFin} (Motivo: ${r.motivo})`;
        }).join('\n')}\n\n`
        : '';

    const instruccionesCalendario = `${bloqueBloqueosTexto}✅ AGENDA REAL DISPONIBLE (HORARIOS LIBRES DE 15 MIN — USA ÚNICAMENTE ESTOS):\n${diasDisponiblesReales.join('\n')}`;

    const sabadoCalc = new Date(hoyMx);
    sabadoCalc.setDate(hoyMx.getDate() + ((6 - hoyMx.getDay() + 7) % 7));
    const fechaSabadoISO = formatIsoLocal(sabadoCalc);

    const domingoCalc = new Date(hoyMx);
    domingoCalc.setDate(hoyMx.getDate() + ((0 - hoyMx.getDay() + 7) % 7));
    const fechaDomingoISO = formatIsoLocal(domingoCalc);

    const MAX_REINTENTOS = 3
    let respuestaRaw = ''
    const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_GENERATIVE_AI_API_KEY || ''

    for (let intento = 1; intento <= MAX_REINTENTOS; intento++) {
        try {
            const ai = new GoogleGenAI({ apiKey })
            const promocionEnviosActiva = await verificarPromocionEnviosActiva();

            const [serviciosActivos, configTaller] = await Promise.all([
                prisma.servicioCatalogo.findMany({
                    where: { activo: true },
                    orderBy: [{ categoria: 'asc' }, { nombre: 'asc' }]
                }),
                prisma.configuracionTaller.findUnique({
                    where: { id: 'global' }
                })
            ]);

            const catalogoExtra = serviciosActivos.length > 0
                ? serviciosActivos
                    .map(s => `- ${s.nombre} (${s.categoria}): $${s.precio} MXN${s.descripcion ? ` (${s.descripcion})` : ''}`)
                    .join('\n')
                : '';

            const systemInstruction = obtenerSystemInstructions({
                fechaHoyString,
                fechaSabadoISO,
                fechaDomingoISO,
                promocionEnviosActiva,
                folioOrden,
                equipoRegistro,
                fallaRegistro,
                costoPactado,
                instruccionesCalendario,
                tiempoEntregaActual: configTaller?.tiempoEntregaActual,
                notaCargaTrabajo: configTaller?.notaCargaTrabajo,
                catalogoExtra,
                nombreClienteActual: clientePrisma?.nombre
            });

            const response = await ai.models.generateContent({
                model: 'gemini-2.5-flash',
                contents: historial,
                config: {
                    systemInstruction,
                    thinkingConfig: { thinkingBudget: 0 }
                }
            })
            respuestaRaw = response.text || ''
            break
        } catch (error: any) {
            console.error(`🔴 [GEMINI REINTENTO ${intento}/3 FALLÓ]:`, error.message)
            if (intento === MAX_REINTENTOS) {
                if (clientePrisma?.id) {
                    await prisma.cliente.update({
                        where: { id: clientePrisma.id },
                        data: { atendidoPorBot: false, ultimaActividad: new Date(), tieneMensajesSinLeer: true }
                    })
                }
                await dispararAlertaInmediata(telefono10Digitos, '🚨 FALLA TÉCNICA IA', `El motor de IA sufrió una anomalía.`)
                return
            }
            await new Promise(resolve => setTimeout(resolve, 2000))
        }
    }

    try {
        let estatusLead = 'PROSPECTO'
        let tipoSoporteCalculado = 'Remoto'

        const matchAgente = respuestaRaw.includes('__TRANSFERIR_HUMANO__');
        const matchVisita = respuestaRaw.match(/_?_?AGENDAR_VISITA_?_?:\s*([^\n\r]+)/i) || respuestaRaw.match(/_?_?FECHA_CITA_?_?:\s*([^\n\r]+)/i)
        const matchGuiaEnvio = respuestaRaw.match(/_?_?GENERAR_GUIA_?_?:\s*([^\n\r]+)/i)
        const matchCrm = respuestaRaw.match(/\[DATA_CRM\]:\s*([^\n\r]+)/i) || respuestaRaw.match(/_?_?DATOS_CRM_?_?:\s*([^\n\r]+)/i)
        const matchFiscal = respuestaRaw.match(/\[DATA_FISCAL\]:\s*([^\n\r]+)/i) || respuestaRaw.match(/_*DATOS_FISCAL(ES)?_*:\s*([^\n\r]+)/i)

        const debeEnviarFlyer = respuestaRaw.includes('__ENVIAR_FLYER__');

        let respuestaWhatsApp = respuestaRaw
            .replace(/^THOUGHT[\s\S]*?(?=\n\n[¡¿A-Z0-9*])/i, '')
            .replace(/_?_?AGENDAR_VISITA_?_?:[^\n]*/gi, '')
            .replace(/_?_?GENERAR_GUIA_?_?:[^\n]*/gi, '')
            .replace(/_?_?FECHA_CITA_?_?:[^\n]*/gi, '')
            .replace(/\[ISO_DATE:[^\]]*\]/gi, '')
            .replace(/\[DATA_CRM\]:[^\n]*/gi, '')
            .replace(/_?_?DATOS_CRM_?_?:[^\n]*/gi, '')
            .replace(/\[DATA_FISCAL\]:[^\n]*/gi, '')
            .replace(/_*DATOS_FISCAL(ES)?_*:[^\n]*/gi, '')
            .replace(/__TRANSFERIR_HUMANO__/gi, '')
            .replace(/__ENVIAR_FLYER__/g, '')
            .trim()

        let nombreCrm = 'Cliente WhatsApp', dispositivoCrm = 'PC/Laptop', fallaCrm = 'Soporte General'
        if (matchCrm) {
            const campos = matchCrm[1].split('|')
            if (campos[0]) nombreCrm = campos[0].trim()
            if (campos[1]) dispositivoCrm = campos[1].trim()
            if (campos[2]) fallaCrm = campos[2].trim()
        }

        let reqFactura = 'NO', rfcCrm = '', nombreFiscalCrm = '', cpCrm = '', regimenCrm = '', usoCfdiCrm = '', correoCrm = ''
        if (matchFiscal) {
            const camposFiscales = matchFiscal[1].split('|')
            if (camposFiscales[0]) {
                const valorRawFactura = camposFiscales[0].trim().toUpperCase()
                reqFactura = (valorRawFactura.includes('SI') || valorRawFactura.includes('SÍ') || valorRawFactura.includes('REQ')) ? 'SI' : 'NO'
            }
            if (camposFiscales[1]) rfcCrm = camposFiscales[1].trim().toUpperCase()
            if (camposFiscales[2]) nombreFiscalCrm = camposFiscales[2].trim().toUpperCase()
            if (camposFiscales[3]) cpCrm = camposFiscales[3].trim()
            if (camposFiscales[4]) regimenCrm = camposFiscales[4].trim()
            if (camposFiscales[5]) usoCfdiCrm = camposFiscales[5].trim()
            if (camposFiscales[6]) correoCrm = camposFiscales[6].trim()
        }

        const telefonoParaCita = telefono10Digitos

        if (esNombreInvalido(nombreCrm)) {
            if (!esNombreInvalido(clientePrisma?.nombre)) {
                nombreCrm = clientePrisma.nombre
            } else {
                nombreCrm = 'Cliente WhatsApp'
            }
        }

        if (dispositivoCrm.toLowerCase() === 'dispositivo' || dispositivoCrm.toLowerCase() === 'no especificado' || dispositivoCrm.toLowerCase() === 'n/a') {
            dispositivoCrm = ticketMasReciente?.equipo || 'Equipo'
        }
        if (fallaCrm.toLowerCase() === 'falla' || fallaCrm.toLowerCase() === 'no especificada' || fallaCrm.toLowerCase() === 'n/a') {
            fallaCrm = ticketMasReciente?.fallaReportada || 'Soporte General'
        }

        await registrarEnPrismaDB(telefonoParaCita, nombreCrm, mensajeCliente, respuestaWhatsApp)

        if (matchCrm && ticketMasReciente && ticketMasReciente.numeroOrden.startsWith('LEAD-')) {
            await prisma.ticket.update({
                where: { id: ticketMasReciente.id },
                data: {
                    equipo: dispositivoCrm,
                    fallaReportada: fallaCrm
                }
            }).catch(() => { })
        }

        if (matchAgente) {
            const clienteActualizado = await prisma.cliente.upsert({
                where: { telefono: telefonoParaCita },
                update: { atendidoPorBot: false, ultimaActividad: new Date(), tieneMensajesSinLeer: true },
                create: { telefono: telefonoParaCita, nombre: nombreCrm, atendidoPorBot: false, ultimaActividad: new Date(), tieneMensajesSinLeer: true }
            })

            estatusLead = 'REVISION_MANUAL'

            let ticketLead = ticketMasReciente;
            if (!ticketLead || ticketLead.estado === 'ENTREGADO' || ticketLead.estado === 'RECHAZADO') {
                ticketLead = await prisma.ticket.create({
                    data: {
                        numeroOrden: `LEAD-${telefonoParaCita}`,
                        equipo: dispositivoCrm,
                        fallaReportada: `${fallaCrm} (Solicitó Humano)`,
                        estado: 'ESPERANDO_APROBACION',
                        clienteId: clienteActualizado.id,
                        notasInternas: `[LEAD EN ESPERA]: El cliente solicita atención humana u objetó el precio. Último mensaje: "${mensajeCliente}"`
                    }
                });
                ticketMasReciente = ticketLead;
            } else {
                ticketLead = await prisma.ticket.update({
                    where: { id: ticketLead.id },
                    data: { estado: 'ESPERANDO_APROBACION' }
                });
                ticketMasReciente = ticketLead;
            }

            await dispararAlertaInmediata(
                telefonoParaCita,
                '🚨 S.O.S. AGENTE',
                `¡Julio, entra al chat! El cliente solicitó un humano o rechazó el precio.\n*Cliente:* ${nombreCrm} (${telefonoParaCita})\n*Folio:* ${ticketLead.numeroOrden}\n*Último mensaje:* "${mensajeCliente}"`
            )
        }

        if (matchVisita || ticketMasReciente?.equipo?.toLowerCase().includes('laboratorio')) {
            tipoSoporteCalculado = 'Visita Física'
        } else if (matchGuiaEnvio || ticketMasReciente?.equipo?.toLowerCase().includes('paquete')) {
            tipoSoporteCalculado = 'Envío Paquetería'
        } else if (ticketMasReciente?.costoReparacion && parseFloat(ticketMasReciente.costoReparacion) !== 419) {
            tipoSoporteCalculado = 'Reparación Física'
        }

        if (matchVisita) {
            const fechaExtraida = matchVisita[1].trim()
            const fechaParseada = new Date(fechaExtraida)

            if (isNaN(fechaParseada.getTime())) {
                respuestaWhatsApp = `¡Entendido! Para poder agendar tu visita, ¿podrías indicarme la fecha y hora exacta? 🗓️`
                estatusLead = 'POR_AGENDAR'
            } else {
                const resultadoAgenda = await procesarCitaEnCalendar(
                    telefonoParaCita,
                    nombreCrm,
                    fechaExtraida,
                    mensajeCliente,
                    rangosBloqueados
                )
                if (resultadoAgenda.exitoso) {
                    const fechaEfectivaIso = resultadoAgenda.fechaIsoFinal || fechaExtraida
                    const fechaEfectivaObj = new Date(fechaEfectivaIso)

                    if (!resultadoAgenda.yaExistia) {
                        const etiquetaTitulo = resultadoAgenda.reagendada
                            ? '🔄 *Cita Reagendada en Laboratorio*'
                            : '🎫 *Cita Confirmada en Laboratorio*'

                        const avisoReubicacion = resultadoAgenda.autoReubicada
                            ? `\n⚡ _Nota: El horario anterior se ocupó justo hace un instante, así que te asigné automáticamente el siguiente turno disponible de 15 min._`
                            : ''

                        const lineaTitular = !esNombreInvalido(nombreCrm) ? `\n👤 *Titular:* ${nombreCrm}` : ''

                        respuestaWhatsApp = `${respuestaWhatsApp}${avisoReubicacion}\n\n${etiquetaTitulo}${lineaTitular}\n📅 *Fecha:* ${fechaEfectivaObj.toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long' })}\n⏰ *Hora:* ${fechaEfectivaObj.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })} (turno de 15 min)\n\n⚠️ *Importante:* Por bioseguridad del laboratorio, no recibimos equipos con plaga de insectos.\n¡Tu espacio de recepción ha quedado reservado con éxito! 🛠️⚙️`

                        await registrarCitaEnPrismaDB(telefonoParaCita, nombreCrm, 'Entrega Presencial en Caseta Principal', fechaEfectivaIso, 0, 'ENTREGA')

                        const clienteDb = await prisma.cliente.upsert({
                            where: { telefono: telefonoParaCita },
                            update: { nombre: nombreCrm, atendidoPorBot: true, ultimaActividad: new Date(), tieneMensajesSinLeer: true },
                            create: { telefono: telefonoParaCita, nombre: nombreCrm, atendidoPorBot: true, ultimaActividad: new Date(), tieneMensajesSinLeer: true }
                        });

                        const tagIso = `[ISO_DATE: ${fechaEfectivaIso}]`

                        await prisma.ticket.upsert({
                            where: { numeroOrden: `LEAD-${telefonoParaCita}` },
                            update: {
                                equipo: dispositivoCrm,
                                fallaReportada: `${fallaCrm} (Cita Presencial)`,
                                estado: 'ESPERANDO_APROBACION',
                                notasInternas: `${tagIso} [AGENDADO] Cita presencial agendada por IA`,
                                botActivo: true
                            },
                            create: {
                                numeroOrden: `LEAD-${telefonoParaCita}`,
                                equipo: dispositivoCrm,
                                fallaReportada: `${fallaCrm} (Cita Presencial)`,
                                estado: 'ESPERANDO_APROBACION',
                                clienteId: clienteDb.id,
                                notasInternas: `${tagIso} [AGENDADO] Cita presencial agendada por IA`,
                                botActivo: true
                            }
                        });

                        await dispararAlertaInmediata(
                            telefonoParaCita,
                            'AGENDADO',
                            `${nombreCrm} ${resultadoAgenda.reagendada ? 'reagendó' : 'agendó'} Visita para el ${fechaEfectivaObj.toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long' })} a las ${fechaEfectivaObj.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })}`
                        )
                    }
                    estatusLead = 'AGENDADO'
                } else {
                    // Solo llega aquí si el día completo se llenó o cae en fecha bloqueada
                    const saludoSeguro = !esNombreInvalido(nombreCrm) ? `¡Hola, ${nombreCrm}!` : '¡Hola!'
                    respuestaWhatsApp = `${saludoSeguro} Ese día ya tiene todos los turnos de 15 minutos ocupados o el laboratorio permanece cerrado. ¿Te gustaría que revisemos disponibilidad para el siguiente día hábil? 🗓️`
                    estatusLead = 'POR_AGENDAR'
                }
            }
        }

        if (matchGuiaEnvio) {
            const datosGuiaExtraidos = matchGuiaEnvio[1].trim()

            const clienteDb = await prisma.cliente.upsert({
                where: { telefono: telefonoParaCita },
                update: { nombre: nombreCrm, atendidoPorBot: true, ultimaActividad: new Date(), tieneMensajesSinLeer: true },
                create: { telefono: telefonoParaCita, nombre: nombreCrm, atendidoPorBot: true, ultimaActividad: new Date(), tieneMensajesSinLeer: true }
            });

            const notasConEtiquetaLogistica = `[RECOLECCION] [GUIA PENDIENTE] Datos de envío extraídos: ${datosGuiaExtraidos}`

            await prisma.ticket.upsert({
                where: { numeroOrden: `LEAD-${telefonoParaCita}` },
                update: {
                    equipo: dispositivoCrm,
                    fallaReportada: `${fallaCrm} (Requiere Envío)`,
                    estado: 'ESPERANDO_APROBACION',
                    notasInternas: notasConEtiquetaLogistica,
                    botActivo: true
                },
                create: {
                    numeroOrden: `LEAD-${telefonoParaCita}`,
                    equipo: dispositivoCrm,
                    fallaReportada: `${fallaCrm} (Requiere Envío)`,
                    estado: 'ESPERANDO_APROBACION',
                    clienteId: clienteDb.id,
                    notasInternas: notasConEtiquetaLogistica,
                    botActivo: true
                }
            });

            await dispararAlertaInmediata(
                telefonoParaCita,
                'GUIA_PENDIENTE',
                `¡El cliente ${nombreCrm} aceptó el envío y mandó sus datos!\n📋 ${datosGuiaExtraidos}\n\n👉 Entra a tu Dashboard, cotiza el C.P., y genérale la guía PDF.`
            );
            estatusLead = 'GUIA_PENDIENTE';
        }

        if (matchFiscal && reqFactura === 'SI') {
            await dispararAlertaInmediata(
                telefonoParaCita,
                '🧾 DATOS FISCALES RECIBIDOS',
                `Cliente *${nombreCrm}* (${telefonoParaCita}) solicitó factura:\n• RFC: ${rfcCrm}\n• Razón Social: ${nombreFiscalCrm}\n• CP: ${cpCrm} | Régimen: ${regimenCrm}\n• Uso CFDI: ${usoCfdiCrm} | Correo: ${correoCrm}`
            );
        }

        historial.push({ role: 'model', parts: [{ text: respuestaWhatsApp }] })
        if (historial.length > 14) historial = historial.slice(-14)
        MEMORIA_CHAT.set(numeroCliente, historial)

        // 🚀 DISPARO A WHATSAPP Y ENCABEZADO DE IMAGEN (INFOGRAFÍA)
        const APP_URL = process.env.NEXT_PUBLIC_APP_URL || 'https://soporte.soltecot.com'
        const urlFlyer = `${APP_URL}/flyer-soltecot.jpg`
        let enviadoConImagen = false

        if (debeEnviarFlyer && WHATSAPP_TOKEN && PHONE_NUMBER_ID) {
            try {
                const toMeta = `52${telefono10Digitos}`
                const resImg = await fetch(`https://graph.facebook.com/v20.0/${PHONE_NUMBER_ID}/messages`, {
                    method: 'POST',
                    headers: {
                        'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({
                        messaging_product: 'whatsapp',
                        recipient_type: 'individual',
                        to: toMeta,
                        type: 'image',
                        image: {
                            link: urlFlyer,
                            caption: respuestaWhatsApp
                        }
                    })
                })
                enviadoConImagen = resImg.ok
            } catch (e) {
                console.error('⚠️ Error enviando flyer visual:', e)
            }
        }

        if (!enviadoConImagen) {
            await enviarMensajeWhatsApp(numeroCliente, respuestaWhatsApp)
        }

        // 🟢 AQUÍ APAGAMOS EL PUNTITO VERDE PORQUE LA IA YA CONTESTÓ
        try {
            const clienteFresco = await prisma.cliente.findFirst({
                where: { telefono: { endsWith: telefono10Digitos } }
            });

            if (clienteFresco?.id) {
                await prisma.cliente.update({
                    where: { id: clienteFresco.id },
                    data: {
                        ultimaActividad: new Date(),
                        tieneMensajesSinLeer: false
                    }
                });

                await prisma.mensaje.create({
                    data: { texto: mensajeCliente, origen: 'CLIENTE', clienteId: clienteFresco.id }
                });

                await prisma.mensaje.create({
                    data: { texto: respuestaWhatsApp, origen: 'BOT', clienteId: clienteFresco.id }
                });
            }
        } catch (errChat) {
            console.error('🔴 Error guardando chat efímero:', errChat);
        }

        let totalCobrado = "", montoNeto = "", ivaCalculado = ""

        if (ticketMasReciente?.costoReparacion) {
            const costoTotal = parseFloat(ticketMasReciente.costoReparacion)
            if (!isNaN(costoTotal)) {
                totalCobrado = costoTotal.toFixed(2)
                const neto = costoTotal / 1.16
                montoNeto = neto.toFixed(2)
                ivaCalculado = (costoTotal - neto).toFixed(2)
            }
        } else {
            totalCobrado = "Por cotizar"; montoNeto = "Pendiente"; ivaCalculado = "Pendiente"
        }

        const estatusSatCalculado = reqFactura === 'SI' ? 'PENDIENTE TIMBRADO' : 'NO REQUIERE'

        const folioParaGoogle = ticketMasReciente?.numeroOrden || 'SOL-REM-PENDIENTE'
        const equipoYFalla = `${dispositivoCrm} - ${fallaCrm}`

        await registrarHistorialEnHoja1(telefonoParaCita, mensajeCliente, respuestaWhatsApp, estatusLead, nombreCrm, dispositivoCrm, fallaCrm)
        await registrarFinanzasEnFacturacion(
            folioParaGoogle, telefonoParaCita, nombreCrm, tipoSoporteCalculado, equipoYFalla, estatusLead,
            reqFactura, rfcCrm, nombreFiscalCrm, cpCrm, regimenCrm, usoCfdiCrm, correoCrm,
            montoNeto, ivaCalculado, totalCobrado, estatusSatCalculado
        )

    } catch (error: any) {
        console.error('🔴 Error crítico en el bloque de salida total:', error.message)
    }
}

// =========================================================================
// 🛡️ RECEPTORES Y VERIFICACIONES DE CAPA DE RED (GET / POST)
// =========================================================================
export async function GET(req: Request) {
    try {
        const { searchParams } = new URL(req.url)
        const mode = searchParams.get('hub.mode')
        const token = searchParams.get('hub.verify_token')
        const challenge = searchParams.get('hub.challenge')

        const VERIFY_TOKEN = process.env.WHATSAPP_VERIFY_TOKEN

        if (mode && token) {
            if (mode === 'subscribe' && token === VERIFY_TOKEN) {
                return new Response(challenge, { status: 200 })
            } else {
                return new Response('Forbidden', { status: 403 })
            }
        }
        return new Response('Bad Request', { status: 400 })
    } catch (error: any) {
        return new Response('Error', { status: 500 })
    }
}

export async function POST(req: Request) {
    try {
        const body = await req.json()

        if (body.object !== 'whatsapp_business_account') {
            return new Response('Ignorado', { status: 200 })
        }

        const entry = body.entry?.[0]
        const change = entry?.changes?.[0]
        const value = change?.value

        if (!value || !value.messages || value.messages.length === 0) {
            return new Response('Ignorado Estatus', { status: 200 })
        }

        const message = value.messages[0]

        let mensajeCliente = ''
        if (message.type === 'text') {
            mensajeCliente = message.text?.body || ''
        } else if (message.type === 'button') {
            mensajeCliente = message.button?.text || message.button?.payload || ''
        } else if (message.type === 'interactive') {
            mensajeCliente = message.interactive?.button_reply?.title || message.interactive?.list_reply?.title || ''
        } else {
            return new Response('Ignorado Multimedia', { status: 200 })
        }

        const messageId = message.id

        if (messageId) {
            try {
                await prisma.$executeRaw`CREATE TABLE IF NOT EXISTS "WebhookLog" ("id" TEXT PRIMARY KEY, "createdAt" TIMESTAMP DEFAULT CURRENT_TIMESTAMP);`
                await prisma.$executeRaw`INSERT INTO "WebhookLog" ("id") VALUES (${messageId});`
            } catch (error) {
                return new Response('Retry Ignorado por Concurrencia', { status: 200 })
            }
        }

        const numeroCliente = message.from

        if (numeroCliente.includes('5546088200')) {
            return new Response('Eco Ignorado', { status: 200 })
        }

        if (mensajeCliente && numeroCliente) {
            const telefonoLimpio = numeroCliente.replace(/[^0-9]/g, '')
            const telefono10Digitos = telefonoLimpio.slice(-10)
            const textoNormalizado = mensajeCliente.trim().toLowerCase()

            let cliente = await prisma.cliente.findFirst({
                where: {
                    OR: [
                        { telefono: numeroCliente },
                        { telefono: telefonoLimpio },
                        { telefono: telefono10Digitos }
                    ]
                }
            })

            if (!cliente) {
                cliente = await prisma.cliente.create({
                    data: {
                        telefono: telefono10Digitos,
                        nombre: 'Cliente WhatsApp',
                        atendidoPorBot: true,
                        ultimaActividad: new Date(),
                        tieneMensajesSinLeer: true
                    }
                })
            } else {
                cliente = await prisma.cliente.update({
                    where: { id: cliente.id },
                    data: {
                        ultimaActividad: new Date(),
                        tieneMensajesSinLeer: true
                    }
                })
            }

            // ====================================================================
            // 🛑 RESETEO NUCLEAR ADMIN (COMANDO SECRETO)
            // ====================================================================
            if (textoNormalizado === 'kanzer1986') {
                if (typeof MEMORIA_CHAT !== 'undefined') {
                    MEMORIA_CHAT.delete(numeroCliente)
                    MEMORIA_CHAT.delete(`B2B_${numeroCliente}`)
                }

                await prisma.mensaje.deleteMany({ where: { clienteId: cliente.id } });
                await prisma.cita.deleteMany({ where: { telefono: cliente.telefono } });
                await prisma.ticket.deleteMany({ where: { clienteId: cliente.id } });
                await prisma.cliente.delete({ where: { id: cliente.id } });

                await enviarMensajeWhatsApp(numeroCliente, "🧨 [SISTEMA]: Hard Reset ejecutado. Historial, tickets y perfil destruidos. Eres un cliente nuevo.");
                return new Response('Bot reseteado nuclearmente', { status: 200 })
            }

            // ====================================================================
            // 🟢 RESPUESTA A BOTÓN PLANTILLA: "AÚN ME INTERESA"
            // ====================================================================
            const esAunMeInteresa = textoNormalizado.includes('aún me interesa') ||
                textoNormalizado.includes('aun me interesa') ||
                mensajeCliente.includes('Aún me interesa');

            if (esAunMeInteresa) {
                await prisma.cliente.update({
                    where: { id: cliente.id },
                    data: { atendidoPorBot: true, ultimaActividad: new Date(), tieneMensajesSinLeer: false }
                });

                await prisma.ticket.updateMany({
                    where: { clienteId: cliente.id, estado: 'ESPERANDO_APROBACION' },
                    data: { botActivo: true }
                });

                const mensajeReactivacion = `¡Excelente! Qué gusto saludarte de nuevo. 😊\n\nPara el servicio de tu equipo, ¿te gustaría agendar una **visita presencial** en nuestro laboratorio o prefieres **cotizar el envío por paquetería**? 🛠️`;

                await enviarMensajeWhatsApp(numeroCliente, mensajeReactivacion);

                await prisma.mensaje.create({
                    data: { texto: `⚡ [Respuesta Plantilla]: ${mensajeCliente}`, origen: 'CLIENTE', clienteId: cliente.id }
                });
                await prisma.mensaje.create({
                    data: { texto: mensajeReactivacion, origen: 'BOT', clienteId: cliente.id }
                });

                return new Response('Reactivación procesada', { status: 200 });
            }

            // ====================================================================
            // 🔴 RESPUESTA A BOTÓN PLANTILLA: "YA LO RESOLVÍ" (PURGA COMPLETA EN NEON DB)
            // ====================================================================
            const esYaLoResolvi = textoNormalizado.includes('ya lo resolví') ||
                textoNormalizado.includes('ya lo resolvi') ||
                mensajeCliente.includes('Ya lo resolví');

            if (esYaLoResolvi) {
                const mensajeDespedida = "¡Entendido! Agradecemos mucho que nos avises. Guardamos tu atención y quedamos a la orden para cualquier servicio futuro. ¡Que tengas un excelente día! 👋";
                await enviarMensajeWhatsApp(numeroCliente, mensajeDespedida);

                if (typeof MEMORIA_CHAT !== 'undefined') {
                    MEMORIA_CHAT.delete(numeroCliente);
                    MEMORIA_CHAT.delete(`B2B_${numeroCliente}`);
                }

                await prisma.mensaje.deleteMany({ where: { clienteId: cliente.id } });
                await prisma.cita.deleteMany({ where: { telefono: cliente.telefono } });
                await prisma.ticket.deleteMany({ where: { clienteId: cliente.id } });
                await prisma.cliente.delete({ where: { id: cliente.id } });

                return new Response('Purga procesada', { status: 200 });
            }

            // ====================================================================
            // 🚪 OPT-OUT CLIENTE GENÉRICO ("YA NO", "NO GRACIAS")
            // ====================================================================
            const esOptOut = textoNormalizado === 'ya no' ||
                textoNormalizado === 'no gracias' ||
                textoNormalizado === 'cancelar' ||
                textoNormalizado === 'cancelar servicio' ||
                textoNormalizado.includes('ya no quiero');

            if (esOptOut) {
                if (typeof MEMORIA_CHAT !== 'undefined') {
                    MEMORIA_CHAT.delete(numeroCliente)
                    MEMORIA_CHAT.delete(`B2B_${numeroCliente}`)
                }

                await prisma.ticket.updateMany({
                    where: {
                        clienteId: cliente.id,
                        estado: { notIn: ['ENTREGADO', 'RECHAZADO'] }
                    },
                    data: { estado: 'RECHAZADO', notasInternas: '[OPT-OUT] El cliente declinó o cerró el seguimiento.' }
                });

                const mensajeDespedida = "¡Entendido! Hemos cerrado tu solicitud actual. Si algún día vuelves a necesitar ayuda con tus equipos, aquí estaremos con mucho gusto. ¡Que tengas un excelente día! 👋";
                await enviarMensajeWhatsApp(numeroCliente, mensajeDespedida);

                return new Response('Opt-out procesado con éxito', { status: 200 });
            }

            // ====================================================================
            // 🚨 BOTONES DE ATENCIÓN HUMANA
            // ====================================================================
            const esBotonReactivacion = message.type === 'button' ||
                message.type === 'interactive' ||
                textoNormalizado.includes('hablar con el ing. julio') ||
                textoNormalizado.includes('ing. julio');

            if (esBotonReactivacion) {
                await prisma.cliente.update({
                    where: { id: cliente.id },
                    data: { atendidoPorBot: false, ultimaActividad: new Date(), tieneMensajesSinLeer: true }
                });

                await prisma.mensaje.create({
                    data: {
                        texto: `⚡ [Respuesta a Botón]: ${mensajeCliente}`,
                        origen: 'CLIENTE',
                        clienteId: cliente.id
                    }
                });

                const nombreEsteticoReact = !esNombreInvalido(cliente.nombre) ? cliente.nombre : 'WhatsApp';
                await dispararAlertaInmediata(
                    telefono10Digitos,
                    '💬 CLIENTE REACTIVADO',
                    `El cliente *${nombreEsteticoReact}* (${telefono10Digitos}) presionó el botón *"${mensajeCliente}"*. La ventana de 24h de WhatsApp está abierta y lista en el panel.`
                );

                await enviarMensajeWhatsApp(
                    numeroCliente,
                    "👋 ¡Hola! He notificado directamente al Ingeniero Julio. En un momento tomará tu chat desde el panel de control para atenderte. 🔬"
                );

                return new Response('Reactivación por botón procesada con éxito', { status: 200 });
            }

            let ticketActivo = await prisma.ticket.findFirst({
                where: {
                    clienteId: cliente.id,
                    estado: { notIn: ['ENTREGADO', 'RECHAZADO'] }
                }
            })

            if (!ticketActivo) {
                ticketActivo = await prisma.ticket.create({
                    data: {
                        numeroOrden: `LEAD-${telefono10Digitos}`,
                        equipo: 'Consulta WhatsApp',
                        fallaReportada: mensajeCliente,
                        estado: 'ESPERANDO_APROBACION',
                        clienteId: cliente.id,
                        botActivo: true
                    }
                })
            }

            if (cliente.atendidoPorBot === false) {
                await prisma.mensaje.create({
                    data: {
                        texto: mensajeCliente,
                        origen: 'CLIENTE',
                        clienteId: cliente.id
                    }
                })

                await dispararAlertaInmediata(
                    telefono10Digitos,
                    '📥 ATENCIÓN MANUAL',
                    `El cliente en atención humana envió un nuevo mensaje:\n💬 "${mensajeCliente}"`
                )

                return new Response('Atendido de forma manual', { status: 200 })
            }

            await ejecutarLogicaIA(mensajeCliente, numeroCliente)
        }

        return new Response('Processed', { status: 200 })
    } catch (error: any) {
        console.error('🔴 Error en Receptor Webhook Meta:', error?.message || error)
        return new Response('Error', { status: 500 })
    }
}

function calcularServicioDeMensaje(textoSinAcentos: string): string {
    if (textoSinAcentos.includes("soporte tecnico") || textoSinAcentos.includes("soporte")) return "Pólizas de Soporte";
    if (textoSinAcentos.includes("infraestructura") || textoSinAcentos.includes("redes")) return "Infraestructura y Redes";
    if (textoSinAcentos.includes("cloud") || textoSinAcentos.includes("respaldo")) return "Soluciones Cloud y Respaldos";
    if (textoSinAcentos.includes("desarrollo") || textoSinAcentos.includes("software")) return "Desarrollo de Software a la Medida";
    return "General / No especificado";
}

async function registrarAnaliticaB2BEnSheets(telefono: string, nombre: string, empresa: string, equipos: string, servicio: string, estadoFinal: string) {
    try {
        const sheetId = process.env.GOOGLE_B2B_SHEETS_ID || SPREADSHEET_ID;
        if (!sheetId) return;

        const auth = obtenerAuthGoogle(['https://www.googleapis.com/auth/spreadsheets']);
        if (!auth) return;

        const sheets = google.sheets({ version: 'v4', auth });

        const fechaHoy = new Date().toLocaleString("es-MX", { timeZone: "America/Mexico_City", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
        const filaDatos = [fechaHoy, telefono, nombre, empresa, equipos, servicio, "SÍ", estadoFinal];

        await sheets.spreadsheets.values.append({
            spreadsheetId: sheetId,
            range: 'AnaliticaLeads!A:H',
            valueInputOption: 'USER_ENTERED',
            requestBody: { values: [filaDatos] }
        });
    } catch (e: any) {
        console.error("🔴 Error al escribir analítica B2B en Sheets:", e.message);
    }
}