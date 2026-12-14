import { prisma } from './prisma'

// ⏸️ Interruptor manual para pausar o reactivar la promoción de envíos ($50 MXN)
const PROMOCION_ENVIOS_PAUSADA = true

export async function verificarPromocionEnviosActiva(): Promise<boolean> {
    if (PROMOCION_ENVIOS_PAUSADA) {
        return false
    }

    try {
        // Contamos cuántas órdenes tienen registrada la etiqueta de guía generada o solicitada
        const totalGuias = await prisma.ticket.count({
            where: {
                OR: [
                    { notasInternas: { contains: '[GUIA_GENERADA]' } },
                    { notasInternas: { contains: '[GUIA PENDIENTE]' } },
                    { notasInternas: { contains: '[GUIA GENERADA]' } }
                ]
            }
        })

        // Retorna true si llevamos menos de 25 guías
        return totalGuias < 25
    } catch (error) {
        console.error('🔴 Error al verificar la promoción de envíos:', error)
        return false
    }
}