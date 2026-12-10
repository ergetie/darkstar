import type { ReactNode } from 'react'
import { motion } from 'framer-motion'

interface DashboardBentoProps {
    /** The balancer reports enabled: its card exists. */
    showLoadBalancer: boolean
    /** An EV charger is configured: the EV card exists. */
    showEv: boolean
    gridFinancial: ReactNode
    powerFlow: ReactNode
    battery: ReactNode
    loadBalancer: ReactNode
    ev: ReactNode
}

/**
 * Dashboard card placement. Three equally tall columns (the grid stretches them): Grid & Financial on the
 * left; Power Flow then Load Balancer in the middle; Battery & Strategy then EV on the right. The cards that
 * can absorb space grow (Grid & Financial, Load Balancer, Battery & Strategy); Power Flow keeps the height its
 * width gives it. Without a Load Balancer the EV card moves under Power Flow (and grows there); without EV the
 * Battery card fills the right column. Below lg: one column, Flow, Grid & Financial, Battery, Load Balancer, EV.
 */
export default function DashboardBento({
    showLoadBalancer,
    showEv,
    gridFinancial,
    powerFlow,
    battery,
    loadBalancer,
    ev,
}: DashboardBentoProps) {
    const evInMiddle = showEv && !showLoadBalancer
    const evInRight = showEv && showLoadBalancer

    const cell = (key: string, order: string, grow: boolean, node: ReactNode) => (
        <motion.div
            key={key}
            data-testid={`bento-${key}`}
            className={`${order} ${grow ? 'flex flex-col lg:min-h-0 lg:flex-1' : 'shrink-0'} lg:order-none`}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
        >
            {node}
        </motion.div>
    )

    // Below lg the columns dissolve (display: contents) and the cells order themselves.
    const column = 'contents min-w-0 lg:flex lg:flex-col lg:gap-6'

    return (
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.3fr)_minmax(0,0.85fr)] gap-6">
            <div data-testid="bento-col-left" className={column}>
                {cell('finance', 'order-2', true, gridFinancial)}
            </div>
            <div data-testid="bento-col-middle" className={column}>
                {cell('flow', 'order-1', false, powerFlow)}
                {showLoadBalancer && cell('lb', 'order-4', true, loadBalancer)}
                {evInMiddle && cell('ev', 'order-5', true, ev)}
            </div>
            <div data-testid="bento-col-right" className={column}>
                {cell('battery', 'order-3', true, battery)}
                {evInRight && cell('ev', 'order-5', false, ev)}
            </div>
        </div>
    )
}
