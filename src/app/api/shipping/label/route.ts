import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

const CLIENT_ID = process.env.SKYDROPS_CLIENT_ID || ''
const CLIENT_SECRET = process.env.SKYDROPS_CLIENT_SECRET || ''
const ORIGIN_CP = process.env.SKYDROPS_ORIGIN_CP || '54850'

const PRESETS_PAQUETE: Record<string, { length: number; width: number; height: number; weight: number }> = {
    controles: { length: 25, width: 20, height: 12, weight: 1.0 },
    consolas_chicas: { length: 38, width: 35, height: 14, weight: 4.0 },
    consolas_grandes: { length: 45, width: 35, height: 25, weight: 5.5 },
    laptops: { length: 45, width: 35, height: 15, weight: 3.5 }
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
    const data = await response.json()
    return data.access_token
}

async function obtenerUbicacionCompleta(zipCode: string, token: string) {
    try {
        const res = await fetch(`https://api-pro.skydropx.com/api/v1/zip_codes?zip_code=${zipCode}`, {
            headers: {
                'Authorization': `Bearer ${token}`,
                'Accept': 'application/json'
            }
        })
        if (res.ok) {
            const data = await res.json()
            const list = Array.isArray(data) ? data : (data.zip_codes || data.data || [])
            if (list.length > 0) {
                const item = list[0]
                let coloniaValida = 'Centro'
                const coloniasLista: string[] = []
                if (item.colonies && Array.isArray(item.colonies) && item.colonies.length > 0) {
                    coloniaValida = item.colonies[0]
                    coloniasLista.push(...item.colonies)
                } else if (item.neighborhood) {
                    coloniaValida = item.neighborhood
                    coloniasLista.push(item.neighborhood)
                }
                return {
                    country_code: 'MX',
                    postal_code: String(zipCode),
                    area_level1: item.state || item.state_code || 'MEX',
                    area_level2: item.municipality || item.city || 'Cuautitlán',
                    area_level3: coloniaValida,
                    coloniasDisponibles: coloniasLista
                }
            }
        }
    } catch (e) { }
    return {
        country_code: 'MX',
        postal_code: String(zipCode),
        area_level1: 'MEX',
        area_level2: 'Cuautitlán',
        area_level3: 'Centro',
        coloniasDisponibles: ['Centro']
    }
}

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

export async function POST(request: Request) {
    try {
        const body = await request.json()
        const {
            zipCodeDestino,
            tipoPreset = 'controles',
            sentido = 'entrada'
        } = body

        const rawValor = body.valorDeclarado ??
            body.declaredValue ??
            body.valor_declarado ??
            body.declared_value ??
            body.seguroValor ??
            0

        let cleanValorDeclarado = 0
        if (typeof rawValor === 'number') {
            cleanValorDeclarado = rawValor
        } else if (typeof rawValor === 'string') {
            const soloNumeros = rawValor.replace(/[^0-9.]/g, '')
            cleanValorDeclarado = parseFloat(soloNumeros) || 0
        }

        const rawConSeguro = body.conSeguro ?? body.seguro ?? body.insurance
        const conSeguro = rawConSeguro !== undefined
            ? Boolean(rawConSeguro)
            : (cleanValorDeclarado > 0)

        const cleanClienteCP = String(zipCodeDestino || '').replace(/\D/g, '').trim()
        const cleanTallerCP = String(ORIGIN_CP || '54850').replace(/\D/g, '').trim()

        const cleanOrigen = sentido === 'entrada' ? cleanClienteCP : cleanTallerCP
        const cleanDestino = sentido === 'entrada' ? cleanTallerCP : cleanClienteCP

        if (cleanOrigen.length !== 5 || cleanDestino.length !== 5) {
            return NextResponse.json({
                error: 'Tanto el C.P. de origen como el de destino deben tener 5 dígitos válidos.'
            }, { status: 400 })
        }

        const dims = PRESETS_PAQUETE[tipoPreset] || PRESETS_PAQUETE.controles
        const bearerToken = await obtenerBearerToken()

        const addressFrom = await obtenerUbicacionCompleta(cleanOrigen, bearerToken)
        const addressTo = await obtenerUbicacionCompleta(cleanDestino, bearerToken)

        const skydropxPayload: any = {
            quotation: {
                zip_code_from: cleanOrigen,
                zip_code_to: cleanDestino,
                address_from: {
                    country_code: addressFrom.country_code,
                    postal_code: addressFrom.postal_code,
                    area_level1: addressFrom.area_level1,
                    area_level2: addressFrom.area_level2,
                    area_level3: addressFrom.area_level3
                },
                address_to: {
                    country_code: addressTo.country_code,
                    postal_code: addressTo.postal_code,
                    area_level1: addressTo.area_level1,
                    area_level2: addressTo.area_level2,
                    area_level3: addressTo.area_level3
                },
                parcel: {
                    length: Number(dims.length),
                    width: Number(dims.width),
                    height: Number(dims.height),
                    weight: Number(dims.weight),
                    distance_unit: "cm",
                    mass_unit: "kg"
                }
            }
        }

        if (conSeguro && cleanValorDeclarado > 0) {
            skydropxPayload.quotation.insurance = true
            skydropxPayload.quotation.consignment_note_details = {
                declared_value: cleanValorDeclarado,
                currency: "MXN"
            }
            skydropxPayload.quotation.declared_value = cleanValorDeclarado
            skydropxPayload.quotation.parcel.declared_value = cleanValorDeclarado
        }

        const resSkydropx = await fetch('https://api-pro.skydropx.com/api/v1/quotations', {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${bearerToken}`,
                'Content-Type': 'application/json',
                'Accept': 'application/json'
            },
            body: JSON.stringify(skydropxPayload)
        })

        let dataResult = await resSkydropx.json()
        let quotationId = dataResult.id || dataResult.data?.id

        let listaTarifas: any[] = []
        if (dataResult.included) listaTarifas = dataResult.included
        else if (dataResult.rates) listaTarifas = dataResult.rates
        else if (dataResult.data) listaTarifas = dataResult.data
        else if (Array.isArray(dataResult)) listaTarifas = dataResult

        // Polling breve para que respondan todas las paqueterías (Paquetexpress, Estafeta, FedEx, DHL, etc.)
        if (quotationId) {
            await delay(1800)
            const resPolling = await fetch(`https://api-pro.skydropx.com/api/v1/quotations/${quotationId}`, {
                method: 'GET',
                headers: {
                    'Authorization': `Bearer ${bearerToken}`,
                    'Content-Type': 'application/json',
                    'Accept': 'application/json'
                }
            })

            if (resPolling.ok) {
                const dataPolling = await resPolling.json()
                if (dataPolling.included) listaTarifas = dataPolling.included
                else if (dataPolling.rates) listaTarifas = dataPolling.rates
                else if (dataPolling.data) listaTarifas = dataPolling.data
            }
        }

        // Filtramos tarifas exitosas Y excluimos modalidades solo en sucursal (office_delivery_only)
        const tarifasNormalizadas = listaTarifas
            .filter((item: any) => {
                if (!item || item.success !== true) return false
                const a = item.attributes || item
                const soloSucursal = Boolean(a.office_delivery_only) ||
                    String(a.provider_service_name || a.service_level_name || '').toLowerCase().includes('ocurre')
                return !soloSucursal
            })
            .map((item: any) => {
                const a = item.attributes || item

                const proveedor = a.provider_name || a.provider_display_name || a.provider || 'PAQUETERÍA'
                const servicio = a.provider_service_name || a.service_level_name || 'Estándar'

                const precioRaw = a.total ?? a.total_pricing ?? a.amount ?? 0
                const precioNum = parseFloat(String(precioRaw)) || 0
                const dias = a.days ?? a.estimated_days ?? 3
                const seguroNum = parseFloat(String(a.insurance_price ?? a.insurance_fee ?? a.insurance_cost ?? 0)) || 0

                return {
                    rateId: item.id || a.id || 'N/A',
                    proveedor: String(proveedor).toUpperCase(),
                    servicio: String(servicio),
                    precio: precioNum.toFixed(2),
                    precioNum,
                    precioFleteBase: (precioNum - seguroNum).toFixed(2),
                    costoSeguro: seguroNum > 0 ? seguroNum.toFixed(2) : '0.00',
                    seguroNum,
                    diasEstimados: Number(dias) || 3
                }
            })
            .filter(t => t.precioNum > 0)
            .sort((a, b) => a.precioNum - b.precioNum)

        if (tarifasNormalizadas.length === 0) {
            return NextResponse.json({
                error: `SKYDROPS: No se encontraron tarifas a domicilio disponibles para este CP.`
            }, { status: 400 })
        }

        const tarifaGanadora = tarifasNormalizadas[0]

        return NextResponse.json({
            success: true,
            quotationId,
            presetAplicado: tipoPreset,
            dimensiones: dims,
            ubicacionOrigen: addressFrom,
            ubicacionDestino: addressTo,
            valorDeclarado: cleanValorDeclarado,
            conSeguro: Boolean(conSeguro && cleanValorDeclarado > 0),
            cotizacionMejor: tarifaGanadora,
            todasLasTarifas: tarifasNormalizadas
        })

    } catch (error: any) {
        console.error('🔴 [CRITICAL QUOTE ERROR]:', error.message)
        return NextResponse.json({ error: error.message }, { status: 500 })
    }
}