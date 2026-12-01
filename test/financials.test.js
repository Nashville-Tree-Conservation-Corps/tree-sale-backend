import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import request from 'supertest'
import { applyTestEnv, mockFetchOrders, squarespaceOrder } from './helpers.js'

applyTestEnv()

const app = require('../app.js')
const { deps } = require('../auth.js')

const get = (path) => request(app).get(path).set('Authorization', 'Bearer good')
const money = (value) => ({ value, currency: 'USD' })

const order = (overrides = {}) => squarespaceOrder({
    subtotal: money('100.00'),
    discountTotal: money('0.00'),
    shippingTotal: money('0.00'),
    taxTotal: money('0.00'),
    grandTotal: money('100.00'),
    refundedTotal: money('0.00'),
    ...overrides
})

describe('GET /api/financials', () => {
    beforeEach(() => {
        applyTestEnv()
        deps.verifyIdToken = vi.fn().mockResolvedValue({ uid: 'u', email: 'a@b.org', email_verified: true })
        deps.isPinned = vi.fn().mockResolvedValue(true)
    })

    afterEach(() => {
        vi.restoreAllMocks()
        vi.unstubAllGlobals()
    })

    it('totals overall and discounted orders separately, leaving out canceled orders', async () => {
        mockFetchOrders([
            order(),
            order({
                id: 'o2',
                subtotal: money('200.10'),
                discountTotal: money('50.05'),
                grandTotal: money('150.05'),
                discountLines: [{ name: 'MWS', promoCode: 'MWS25', amount: money('50.05') }]
            }),
            order({ id: 'o3', fulfillmentStatus: 'FULFILLED', subtotal: money('40.00'), grandTotal: money('40.00') }),
            order({ id: 'o4', fulfillmentStatus: 'CANCELED', grandTotal: money('999.00') })
        ])

        const res = await get('/api/financials')

        expect(res.status).toBe(200)
        expect(res.body.overall).toMatchObject({ orders: 3, subtotal: 340.1, discounts: 50.05, total: 290.05 })
        expect(res.body.withDiscounts).toMatchObject({ orders: 1, subtotal: 200.1, discounts: 50.05, total: 150.05 })
        expect(res.body.withoutDiscounts).toMatchObject({ orders: 2, total: 140 })
        expect(res.body.fulfilled).toMatchObject({ orders: 1, total: 40 })
        expect(res.body.unfulfilled).toMatchObject({ orders: 2, total: 250.05 })
    })

    it('breaks discounts down by promo code', async () => {
        mockFetchOrders([
            order({ id: 'a', grandTotal: money('80.00'), discountLines: [{ promoCode: 'MWS25', amount: money('20.00') }] }),
            order({ id: 'b', grandTotal: money('60.00'), discountLines: [{ promoCode: 'MWS25', amount: money('15.00') }] }),
            order({ id: 'c', grandTotal: money('90.00'), discountLines: [{ name: 'Volunteer', amount: money('10.00') }] })
        ])

        const res = await get('/api/financials')

        expect(res.body.byCode).toEqual([
            { code: 'MWS25', orders: 2, discounts: 35, total: 140 },
            { code: 'Volunteer', orders: 1, discounts: 10, total: 90 }
        ])
    })

    it('splits item sales into trees, plantings and guards', async () => {
        mockFetchOrders([order({
            lineItems: [
                { productName: 'Red Maple', quantity: 2, unitPricePaid: money('45.00') },
                { productName: 'Tree Guard', quantity: 3, unitPricePaid: money('10.00') },
                { productName: 'Planting Service', quantity: 1, unitPricePaid: money('75.00') }
            ]
        })])

        const res = await get('/api/financials')

        expect(res.body.byCategory).toEqual({
            tree: { quantity: 2, sales: 90 },
            planting: { quantity: 1, sales: 75 },
            guard: { quantity: 3, sales: 30 }
        })
    })

    it('only counts the requested season and rejects a bad one', async () => {
        mockFetchOrders([order(), order({ id: 'old', createdOn: '2024-10-01T12:00:00.000Z', grandTotal: money('500.00') })])

        const res = await get('/api/financials?season=2024-2025')
        expect(res.body.overall).toMatchObject({ orders: 1, total: 500 })

        expect((await get('/api/financials?season=bogus')).status).toBe(400)
    })

    it('requires sign-in', async () => {
        const res = await request(app).get('/api/financials')
        expect(res.status).toBe(401)
    })
})
