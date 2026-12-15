import { NextResponse } from 'next/server'
import { google } from 'googleapis'
import { prisma } from '../../../../lib/prisma'
import { enviarMensajeWhatsApp } from '../../../../lib/whatsapp'

export const dynamic = 'force-dynamic'

const CLIENT_ID = process.env.SKYDROPS_CLIENT_ID || ''
const CLIENT_SECRET = process.env.SKYDROPS_CLIENT_SECRET || ''
const ORIGIN_CP = process.env.SKYDROPS_ORIGIN_CP || '54850'

const GOOGLE_SPREADSHEET_ID = process.env.GOOGLE_SPREADSHEET_ID || ''
const GOOGLE_CLIENT_EMAIL = process.env.GOOGLE_CLIENT_EMAIL || ''
const GOOGLE_PRIVATE_KEY = (process.env.GOOGLE_PRIVATE_KEY || '').replace(/\\n/g, '\n')

const DATOS_LABORATORIO = {
    name: 'Julio Cesar Lopez Castro',
    company: 'Soltecot',
    street1: 'Hacienda Los Geranios MZ 45 LT 14',
    phone: '5546088200',
    email: 'juliolopez@soltecot.com',
    reference: 'Caseta Villas Xaltipa 2-C',
    country_code: 'MX',
    postal_code: ORIGIN_CP,
    area_level1: 'MEX',
    area_level2: 'Cuautitlán',
    area_level3: 'Villas Xaltipa'
}

const PRESETS_PAQUETE: Record<string, { length: number; width: number; height: number; weight: number }> = {
    controles: { length: 25, width: 20, height: 12, weight: 1.0 },
    consolas_chicas: { length: 38, width: 35, height: 14, weight: 4.0 },
    consolas_grandes: { length: 45, width: 35, height: 25, weight: 5.5 },
    laptops: { length: 45, width: 35, height: 15, weight: 3.5 }
}

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function registrarEnGoogleSheets(datosGuia: {
    folioTicket: string
    nombreClienteTel: string
    sentido: string
    cpOrigenDestino: string
    paqueteriaServicio: string
    trackingNumber: string
    costoGuia: string
    labelUrl: string
}) {
    try {
        if (!GOOGLE_SPREADSHEET_ID || !GOOGLE_CLIENT_EMAIL || !GOOGLE_PRIVATE_KEY) return

        const auth = new google.auth.JWT({
            email: GOOGLE_CLIENT_EMAIL,
            key: GOOGLE_PRIVATE_KEY,
            scopes: ['https://www.googleapis.com/auth/spreadsheets']
        })

        const sheets = google.sheets({ version: 'v4', auth })

        const fechaEmision = new Date().toLocaleString('es-MX', {
            timeZone: 'America/Mexico_City',
            dateStyle: 'short',
            timeStyle: 'medium'
        })

        const values = [[
            fechaEmision,
            datosGuia.folioTicket || 'N/A',
            datosGuia.nombreClienteTel || 'N/A',
            datosGuia.sentido || '📥 Recepción',
            datosGuia.cpOrigenDestino || 'N/A',
            datosGuia.paqueteriaServicio || 'Paquetería',
            datosGuia.trackingNumber || 'N/A',
            `$${datosGuia.costoGuia} MXN`,
            datosGuia.labelUrl || 'N/A',
            'Creada'
        ]]

        await sheets.spreadsheets.values.append({
            spreadsheetId: GOOGLE_SPREADSHEET_ID,
            range: 'Logistica!A:J',
            valueInputOption: 'USER_ENTERED',
            requestBody: { values }
        })
    } catch (error: any) {
        console.error('🔴 [GOOGLE SHEETS ERROR]:', error.message)
    }
}

async function obtenerBearerToken() {
    const response = await fetch('https://api-pro.skydropx.com/api/v1/oauth/token', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Accept': 'application/json'
        },
        body: JSON.stringify({
            grant_type: 'client_credentials',
            client_id: CLIENT_ID.trim(),
            client_secret: CLIENT_SECRET.trim()
        })
    })

    if (!response.ok) {
        const errText = await response.text()
        throw new Error(`Autenticación Skydropx fallida: ${errText}`)
    }

    const data = await response.json()
    return data.access_token
}

function extraerDatosDeRespuestaShipment(shipmentData: any) {
    const root = shipmentData?.data || shipmentData || {}
    const attr = root?.attributes || root || {}
    const included = Array.isArray(shipmentData?.included) ? shipmentData.included : []

    const pkgItem = included.find(
        (item: any) =>
            item?.type === 'package' ||
            item?.type === 'packages' ||
            item?.type === 'parcel' ||
            item?.attributes?.tracking_number ||
            item?.attributes?.label_url
    )
    const pkgAttr = pkgItem?.attributes || pkgItem || {}

    const trackingNumber =
        attr.master_tracking_number ||
        attr.tracking_number ||
        pkgAttr.tracking_number ||
        pkgAttr.master_tracking_number ||
        (Array.isArray(attr.tracking_numbers) ? attr.tracking_numbers[0] : null) ||
        ''

    const labelUrl =
        attr.label_url ||
        pkgAttr.label_url ||
        attr.pdf_url ||
        pkgAttr.pdf_url ||
        (Array.isArray(attr.label_urls) ? attr.label_urls[0] : null) ||
        ''

    const carrierName =
        attr.carrier_name ||
        attr.provider_name ||
        pkgAttr.carrier_name ||
        pkgAttr.provider_name ||
        'Paquetería'

    const serviceLevel =
        attr.service_level_name ||
        attr.provider_service_name ||
        pkgAttr.service_level_name ||
        'Estándar'

    const shipmentId = root?.id || attr?.id || ''
    const workflowStatus = attr?.workflow_status || attr?.status || ''
    const errorDetail =
        attr?.error_message ||
        attr?.message ||
        pkgAttr?.error_message ||
        (shipmentData?.errors ? JSON.stringify(shipmentData.errors) : '')

    return {
        shipmentId: String(shipmentId),
        workflowStatus: String(workflowStatus),
        errorDetail: String(errorDetail || ''),
        trackingNumber: String(trackingNumber || '').trim(),
        labelUrl: String(labelUrl || '').trim(),
        carrierName: String(carrierName),
        serviceLevel: String(serviceLevel)
    }
}

export async function POST(request: Request) {
    try {
        const body = await request.json()
        const {
            rateId,
            folioTicket = '',
            nombreClienteTel = '',
            sentido = '📥 Recepción',
            cpOrigenDestino = '',
            costoGuia = '0.00',
            telefono = '',
            nombreCliente = '',
            zipCodeDestino = '',
            calleNumero = '',
            colonia = '',
            municipio = '',
            estado = 'MEX',
            correoCliente = 'cliente@soltecot.com',
            referenciaCliente = 'Domicilio particular',
            tipoPreset = 'controles',
            valorDeclarado = 1000,
            conSeguro = true
        } = body

        if (!rateId) {
            return NextResponse.json({ error: 'Se requiere el rateId de la cotización' }, { status: 400 })
        }

        if (!calleNumero.trim() || !referenciaCliente.trim()) {
            return NextResponse.json({
                error: 'Ingresa la Calle/Número y la Referencia del domicilio del cliente antes de generar la guía.'
            }, { status: 400 })
        }

        const tel10 = String(telefono).replace(/\D/g, '').slice(-10) || '5500000000'
        const nombreFinalCliente = String(nombreCliente || 'Cliente Soltecot').trim().slice(0, 35)
        const correoFinalCliente = String(correoCliente || '').includes('@')
            ? String(correoCliente).trim()
            : 'clientes@soltecot.com'

        const datosDireccionCliente = {
            name: nombreFinalCliente,
            company: 'Particular',
            street1: calleNumero.trim().slice(0, 45),
            phone: tel10,
            email: correoFinalCliente,
            reference: referenciaCliente.trim().slice(0, 35),
            country_code: 'MX',
            postal_code: String(zipCodeDestino).replace(/\D/g, '').slice(0, 5),
            area_level1: estado || 'MEX',
            area_level2: municipio || 'Ciudad de México',
            area_level3: colonia || 'Centro'
        }

        const esEntrada = sentido.includes('Recepción')
        const addressFrom = esEntrada ? datosDireccionCliente : DATOS_LABORATORIO
        const addressTo = esEntrada ? DATOS_LABORATORIO : datosDireccionCliente

        const dims = PRESETS_PAQUETE[tipoPreset] || PRESETS_PAQUETE.controles
        const bearerToken = await obtenerBearerToken()

        // ✅ ESQUEMA SKYDROPX PRO V2 CON PARCELS + PACKAGES COMPATIBLE
        const shipmentPayload = {
            shipment: {
                rate_id: rateId,
                printing_format: 'standard',
                address_from: addressFrom,
                address_to: addressTo,
                parcels: [
                    {
                        length: dims.length,
                        width: dims.width,
                        height: dims.height,
                        weight: dims.weight,
                        distance_unit: 'cm',
                        mass_unit: 'kg',
                        consignment_note: '52161500',
                        package_type: '4G',
                        declared_value: Boolean(conSeguro && Number(valorDeclarado) > 0) ? Number(valorDeclarado) : 500
                    }
                ],
                packages: [
                    {
                        package_number: '1',
                        package_protected: Boolean(conSeguro && Number(valorDeclarado) > 0),
                        declared_value: Boolean(conSeguro && Number(valorDeclarado) > 0) ? Number(valorDeclarado) : 500,
                        consignment_note: '52161500',
                        package_type: '4G',
                        length: dims.length,
                        width: dims.width,
                        height: dims.height,
                        weight: dims.weight
                    }
                ]
            }
        }

        const resShipment = await fetch('https://api-pro.skydropx.com/api/v1/shipments', {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${bearerToken}`,
                'Content-Type': 'application/json',
                'Accept': 'application/json'
            },
            body: JSON.stringify(shipmentPayload)
        })

        const rawResponseText = await resShipment.text()
        console.log('📦 [SKYDROPX SHIPMENT RAW]:', resShipment.status, rawResponseText)

        if (!resShipment.ok) {
            return NextResponse.json(
                { error: `Skydropx (${resShipment.status}): ${rawResponseText}` },
                { status: 400 }
            )
        }

        const initialData = JSON.parse(rawResponseText)
        let parsed = extraerDatosDeRespuestaShipment(initialData)

        // ⏳ POLLING DE HASTA 5 INTENTOS PARA ESPERAR RESPUESTA DE LA PAQUETERÍA
        for (let intento = 0; intento < 5; intento++) {
            if (parsed.trackingNumber && parsed.labelUrl) break
            if (parsed.workflowStatus === 'failed' || parsed.workflowStatus === 'canceled') break
            if (!parsed.shipmentId) break

            await delay(2000)

            const resPoll = await fetch(`https://api-pro.skydropx.com/api/v1/shipments/${parsed.shipmentId}`, {
                method: 'GET',
                headers: {
                    'Authorization': `Bearer ${bearerToken}`,
                    'Content-Type': 'application/json',
                    'Accept': 'application/json'
                }
            })

            if (resPoll.ok) {
                const pollText = await resPoll.text()
                console.log(`🔄 [SKYDROPX POLL ${intento + 1}]:`, pollText)
                const pollJson = JSON.parse(pollText)
                const actualizado = extraerDatosDeRespuestaShipment(pollJson)
                parsed = {
                    ...parsed,
                    workflowStatus: actualizado.workflowStatus || parsed.workflowStatus,
                    errorDetail: actualizado.errorDetail || parsed.errorDetail,
                    trackingNumber: actualizado.trackingNumber || parsed.trackingNumber,
                    labelUrl: actualizado.labelUrl || parsed.labelUrl,
                    carrierName: actualizado.carrierName !== 'Paquetería' ? actualizado.carrierName : parsed.carrierName,
                    serviceLevel: actualizado.serviceLevel !== 'Estándar' ? actualizado.serviceLevel : parsed.serviceLevel
                }
            }
        }

        // 🚨 SI SKYDROPX NO GENERÓ EL RASTREO, DEVOLVEMOS EL DETALLE EXACTO SIN FALSO POSITIVO
        if (!parsed.trackingNumber && !parsed.labelUrl) {
            return NextResponse.json({
                error: `Skydropx no completó la guía (Estado: ${parsed.workflowStatus || 'sin estado'}). Detalle: ${parsed.errorDetail || rawResponseText.slice(0, 350)}`
            }, { status: 400 })
        }

        const trackingFinal = parsed.trackingNumber || parsed.shipmentId
        const labelUrlFinal = parsed.labelUrl || null

        await registrarEnGoogleSheets({
            folioTicket,
            nombreClienteTel,
            sentido,
            cpOrigenDestino,
            paqueteriaServicio: `${parsed.carrierName} - ${parsed.serviceLevel}`,
            trackingNumber: trackingFinal,
            costoGuia,
            labelUrl: labelUrlFinal || 'Ver en Skydropx'
        })

        if (telefono && esEntrada) {
            const mensajeWhatsApp = `📦 *¡Tu guía de envío está lista!* 🎮\n\n` +
                `Hola, *${nombreFinalCliente}*. Te compartimos los detalles de tu guía *${parsed.carrierName}* (Orden *${folioTicket || 'SOL'}*):\n` +
                `• *No. de Guía:* \`${trackingFinal}\`\n` +
                (labelUrlFinal ? `• *Descarga tu guía PDF aquí:* ${labelUrlFinal}\n\n` : `\n`) +
                `🚚 *MODALIDADES DE ENTREGA:*\n` +
                `1️⃣ *Recolección en domicilio:* En horario comercial abierto (9:00 AM a 6:30 PM). Ten el paquete listo y mantente al pendiente del celular.\n` +
                `2️⃣ *Entrega en sucursal:* También puedes llevar tu paquete directamente a la oficina de *${parsed.carrierName}* más cercana con la guía impresa y pegada.\n\n` +
                `📋 *PASOS DE EMBALAJE:*\n` +
                `• Retira cualquier juego o disco de la bandeja.\n` +
                `• Envuelve el equipo con plástico burbuja o material acolchonado.\n` +
                `• Colócalo en una caja rígida donde no se mueva y sella en forma de "H" con cinta gruesa.\n` +
                `• Pega la guía impresa en la parte superior sin tapar el código de barras.\n` +
                `• *(Recuerda que por bioseguridad del laboratorio no se reciben equipos con plaga de insectos).*\n\n` +
                `¡Quedamos al pendiente del trayecto de tu equipo! 🔬🛠️`

            await enviarMensajeWhatsApp(telefono, mensajeWhatsApp)

            const clienteDb = await prisma.cliente.findFirst({
                where: { telefono: { endsWith: tel10 } }
            })

            if (clienteDb) {
                await prisma.mensaje.create({
                    data: {
                        texto: mensajeWhatsApp,
                        origen: 'BOT',
                        clienteId: clienteDb.id
                    }
                })

                await prisma.ticket.updateMany({
                    where: { clienteId: clienteDb.id, estado: { notIn: ['ENTREGADO', 'RECHAZADO'] } },
                    data: {
                        notasInternas: `[GUIA GENERADA] Tracking: ${trackingFinal} | Paquetería: ${parsed.carrierName} | Costo real: $${costoGuia} | URL: ${labelUrlFinal || 'Panel Skydropx'}`
                    }
                })
            }
        }

        return NextResponse.json({
            success: true,
            trackingNumber: trackingFinal,
            labelUrl: labelUrlFinal,
            carrierName: parsed.carrierName
        })

    } catch (error: any) {
        console.error('🔴 [CRITICAL LABEL ERROR]:', error.message)
        return NextResponse.json({ error: error.message }, { status: 500 })
    }
}