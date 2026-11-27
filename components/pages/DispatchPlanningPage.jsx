"use client"

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react"
import Portal from "@/components/ui/portal"
import { getISTTimestamp } from "@/lib/dateUtils"
import { useToast } from "@/hooks/use-toast"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { X, Search, CheckCircle2, Loader2, Truck, FileText, LayoutDashboard, ChevronDown, ChevronRight, PackageCheck, Trash2, RotateCcw, Download, Building, User, XCircle, Package, Calendar } from "lucide-react"
import { exportToExcel } from "@/lib/exportUtils"
import { useNotification } from "@/components/providers/NotificationProvider"
import { supabase } from "@/lib/supabaseClient"
import { groupRowsByPo } from "@/lib/workflowGrouping"

// ── Workflow stage definitions ────────────────────────────────────────────────
const STAGES = [
  { key: "order_received",     label: "Order Received",     bg: "bg-gray-100",   text: "text-gray-700",   dot: "bg-gray-400"   },
  { key: "check_delivery",     label: "Check Delivery",     bg: "bg-orange-100", text: "text-orange-700", dot: "bg-orange-500" },
  { key: "arrange_logistics",  label: "Arrange Logistics",  bg: "bg-blue-100",   text: "text-blue-700",   dot: "bg-blue-500"   },
  { key: "logistics_approval", label: "Logistics Approval", bg: "bg-purple-100", text: "text-purple-700", dot: "bg-purple-500" },
  { key: "dispatch_planning",  label: "Dispatch Planning",  bg: "bg-amber-100",  text: "text-amber-700",  dot: "bg-amber-500"  },
  { key: "accounts_approval",  label: "Accounts Approval",  bg: "bg-indigo-100", text: "text-indigo-700", dot: "bg-indigo-500" },
  { key: "logistic",           label: "Logistic",           bg: "bg-cyan-100",   text: "text-cyan-700",   dot: "bg-cyan-500"   },
  { key: "load_material",      label: "Load Material",      bg: "bg-teal-100",   text: "text-teal-700",   dot: "bg-teal-500"   },
  { key: "wetman_entry",       label: "Wetman Entry",       bg: "bg-lime-100",   text: "text-lime-700",   dot: "bg-lime-500"   },
  { key: "invoice",            label: "Invoice",            bg: "bg-yellow-100", text: "text-yellow-700", dot: "bg-yellow-400" },
  { key: "completed",          label: "Completed",          bg: "bg-green-100",  text: "text-green-700",  dot: "bg-green-500"  },
]
const STAGE_KEYS = STAGES.map((s) => s.key)
const getStageMeta = (key) => STAGES.find((s) => s.key === key) || STAGES[0]

const getOrderRowStage = (order, splits, dispatches) => {
  const dArr = dispatches || []
  const sArr = splits || []
  if (dArr.some((d) => d.Actual4)) return "completed"
  if (dArr.some((d) => d.Actual3)) return "invoice"
  if (dArr.some((d) => d.Actual2)) return "wetman_entry"
  if (dArr.some((d) => d.Actual1)) return "load_material"
  // "Approved" here covers old-flow splits; "Checked" covers new-flow splits
  const splitStatusRank = ["Approved", "Checked", "Dispatched", "Accounts Approved", "Logistic Completed"]
  let bestRank = -1
  for (const s of sArr) {
    const r = splitStatusRank.indexOf(s.status)
    if (r > bestRank) bestRank = r
  }
  if (bestRank >= 4) return "logistic"
  if (bestRank >= 3) return "logistic"
  if (bestRank >= 2) return "accounts_approval"
  if (bestRank >= 0) return "dispatch_planning"  // Approved or Checked → ready for dispatch
  const ls = order.logistics_status
  if (ls === "Pending Approval") return "logistics_approval"
  // New flow: check_delivery happens before arrange_logistics
  if (order.check_delivery_actual) return "arrange_logistics"
  return "check_delivery"
}

// ── Misc ──────────────────────────────────────────────────────────────────────
const STATUS_CHECKED = "Checked"
const STATUS_DISPATCHED = "Dispatched"

const formatDate = (value) => {
  if (!value) return ""
  try {
    const date = new Date(value)
    if (isNaN(date.getTime())) return String(value)
    return `${date.getDate().toString().padStart(2, "0")}/${(date.getMonth() + 1).toString().padStart(2, "0")}/${date.getFullYear()}`
  } catch { return String(value) }
}

const parseToDate = (val) => {
  if (!val) return null
  if (val instanceof Date) return isNaN(val.getTime()) ? null : val
  if (typeof val === "string") {
    const s = val.trim()
    const dmyMatch = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/)
    if (dmyMatch) {
      const d = parseInt(dmyMatch[1], 10)
      const m = parseInt(dmyMatch[2], 10) - 1
      const y = parseInt(dmyMatch[3], 10)
      return new Date(y, m, d)
    }
  }
  const d = new Date(val)
  return isNaN(d.getTime()) ? null : d
}

const isDateInRange = (dateVal, fromStr, toStr) => {
  if (!fromStr && !toStr) return true
  const d = parseToDate(dateVal)
  if (!d) return false

  let from = fromStr ? parseToDate(fromStr) : null
  let to = toStr ? parseToDate(toStr) : null

  if (from && to && from > to) {
    const temp = from
    from = to
    to = temp
  }

  if (from) {
    const fromStart = new Date(from.getFullYear(), from.getMonth(), from.getDate(), 0, 0, 0, 0)
    if (d < fromStart) return false
  }
  if (to) {
    const toEnd = new Date(to.getFullYear(), to.getMonth(), to.getDate(), 23, 59, 59, 999)
    if (d > toEnd) return false
  }
  return true
}

const toNumber = (value, fallback = 0) => {
  const parsed = parseFloat(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

const getOrderPendingQty = (order) => {
  const totalQty = toNumber(order?.["Quantity"])
  const deliveredQty = toNumber(order?.["Delivered"])
  if (order?.["Pending Qty"] !== null && order?.["Pending Qty"] !== undefined && order?.["Pending Qty"] !== "") {
    return Math.max(0, toNumber(order["Pending Qty"]))
  }
  return Math.max(0, totalQty - deliveredQty)
}

const formatQty = (value) =>
  toNumber(value).toLocaleString("en-IN", { maximumFractionDigits: 2 })

const getLineDispatchableQty = (line) => {
  const allocatedQty = Math.max(0, toNumber(line?.allocatedQty))
  const pendingQty = Math.max(0, toNumber(line?.pendingQty, allocatedQty))
  const val = (allocatedQty > 0 && pendingQty > 0) ? Math.min(allocatedQty, pendingQty) : Math.max(allocatedQty, pendingQty)
  return parseFloat(val.toFixed(4))
}

// ── Component ─────────────────────────────────────────────────────────────────
export default function DispatchPlanningPage({ user }) {
  const { updateCount } = useNotification()
  const { toast } = useToast()

  // Table data
  const [splitRows, setSplitRows] = useState([])
  const [dispatchHistory, setDispatchHistory] = useState([])
  const [dashboardGroups, setDashboardGroups] = useState([])
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const fetchInProgress = useRef(false)

  // Tab + search
  const [activeTab, setActiveTab] = useState("overview")
  const [searchTerm, setSearchTerm] = useState("")
  const [filterFirm, setFilterFirm] = useState("all")
  const [filterParty, setFilterParty] = useState("all")
  const [filterProduct, setFilterProduct] = useState("all")
  const [filterDateFrom, setFilterDateFrom] = useState("")
  const [filterDateTo, setFilterDateTo] = useState("")
  const [expandedPOs, setExpandedPOs] = useState(new Set())

  // ── Modal state ──────────────────────────────────────────────────────────────
  const [selectedGroup, setSelectedGroup] = useState(null)   // PO group from groupedDisplayRows
  const [dispatchLines, setDispatchLines] = useState([])     // per-split editable rows
  const [commonForm, setCommonForm] = useState({             // shared across all splits
    typeOfTransporting: "",
    dateOfDispatch: "",
    testCertificateMade: "Yes",
  })
  const [cancelGroup, setCancelGroup] = useState(null)        // PO group pending cancellation confirmation
  const [cancelReason, setCancelReason] = useState("")

  // ── Fetch ────────────────────────────────────────────────────────────────────
  const fetchData = useCallback(async () => {
    if (fetchInProgress.current) return
    fetchInProgress.current = true
    try {
      setLoading(true)

      let orderQuery = supabase
        .from("ORDER RECEIPT")
        .select("*")
        .order("id", { ascending: false })
      if (user.role !== "ADMIN") {
        const userFirms = user.firm ? user.firm.split(",").map((f) => f.trim()) : []
        if (!userFirms.includes("all")) orderQuery = orderQuery.in("Firm Name", userFirms)
      }

      const [
        { data: orderData, error: orderError },
        { data: splitDataInit, error: splitError },
        { data: allSplitsDataInit },
        { data: dispatchData, error: dispatchError },
      ] = await Promise.all([
        orderQuery,
        supabase.from("po_logistics_splits").select("*").in("status", [STATUS_CHECKED, STATUS_DISPATCHED, "Logistic Completed"]).order("id", { ascending: false }),
        supabase.from("po_logistics_splits").select("id, po_id, status, allocated_qty, transporter_name, dispatch_record_id"),
        supabase.from("DISPATCH").select("*").order("id", { ascending: false }),
      ])

      if (orderError) throw orderError
      if (splitError) throw splitError
      if (dispatchError) throw dispatchError

      // Auto-bypass: Ex Factory orders skip Arrange Logistics + Logistics Approval
      // and go directly to Dispatch Planning by auto-creating a Checked split.
      const splitPoIds = new Set((splitDataInit || []).map((s) => s.po_id))
      const exFactoryToBypass = (orderData || []).filter(
        (order) =>
          order["Type Of Transporting"] === "Ex Factory" &&
          order["Actual 2"] &&
          order.check_delivery_actual &&
          (!order.logistics_status || order.logistics_status === "Pending Arrangement") &&
          !splitPoIds.has(order.id)
      )
      let splitData = splitDataInit
      let allSplitsData = allSplitsDataInit
      if (exFactoryToBypass.length > 0) {
        for (const order of exFactoryToBypass) {
          // Guard against race condition: skip if any live split already exists — including one
          // still Pending Approval from a manual Arrange Logistics submit — before inserting
          const { data: existingSplit } = await supabase
            .from("po_logistics_splits")
            .select("id")
            .eq("po_id", order.id)
            .neq("status", "Rejected")
            .limit(1)
          if (existingSplit?.length > 0) continue

          const { data: plan, error: planErr } = await supabase
            .from("po_logistics_plans")
            .insert([{ po_id: order.id, mode: "single", status: "Approved", created_by: "Ex Factory Auto" }])
            .select("id")
            .single()
          if (!planErr && plan) {
            const finalQty = parseFloat(order.Quantity) || 0;
            await supabase.from("po_logistics_splits").insert([{
              plan_id: plan.id,
              po_id: order.id,
              transporter_name: "Ex Factory",
              allocated_qty: Math.max(0, finalQty - (parseFloat(order.logistics_approved_qty) || 0)),
              status: STATUS_CHECKED,
              sort_order: 0,
            }])
            await supabase
              .from("ORDER RECEIPT")
              .update({ 
                logistics_status: "Approved", 
                approved_logistics_plan_id: plan.id,
                logistics_approved_qty: finalQty
              })
              .eq("id", order.id)
            // Mutate local copy so dashboard stage computes correctly this cycle
            order.logistics_status = "Approved"
            order.approved_logistics_plan_id = plan.id
          }
        }
        // Re-fetch splits to include the newly created ones
        const [{ data: refreshedSplits }, { data: refreshedAllSplits }] = await Promise.all([
          supabase.from("po_logistics_splits").select("*").in("status", [STATUS_CHECKED, STATUS_DISPATCHED, "Logistic Completed"]).order("id", { ascending: false }),
          supabase.from("po_logistics_splits").select("po_id, status, allocated_qty, transporter_name, dispatch_record_id"),
        ])
        splitData = refreshedSplits || splitDataInit
        allSplitsData = refreshedAllSplits || allSplitsDataInit
      }

      const orderMap = new Map()
      ;(orderData || []).forEach((row) => orderMap.set(row.id, row))

      // Pending + history split rows
      const mergedSplits = (splitData || []).map((split) => {
        const order = orderMap.get(split.po_id)
        if (!order) return null
        return {
          id: split.id,
          poId: split.po_id,
          planId: split.plan_id,
          splitStatus: split.status || "",
          dispatchRecordId: split.dispatch_record_id || null,
          allocatedQty: parseFloat(split.allocated_qty) || 0,
          transporterName: split.transporter_name || "",
          transporterRate: split.rate || "",
          rateType: split.vehicle_details || "",
          rate: order["Rate Of Material"] || "",
          totalPOValue: order["Total PO Basic Value"] || "",
          freight: order["Freight"] || "",
          freightAmount: parseFloat(order["Freight Amount"]) || 0,
          partyPODate: order["Party PO Date"] || "",
          paymentToBeTaken: order["Payment to Be Taken"] || "",
          gstNumber: order["Gst Number"] || "",
          contactPersonName: order["Contact Person Name"] || "",
          address: order["Address"] || "",
          specificConcern: order["Specific Concern"] || "",
          checkDeliveryActual: split.check_delivery_actual || "",
          rawDate: split.check_delivery_actual || order.check_delivery_actual || order["Party PO Date"] || null,
          doNumber: order["DO-Delivery Order No."] || "",
          partyPONumber: order["PARTY PO NO (As Per Po Exact)"] || "",
          partyName: order["Party Names"] || "",
          productName: order["Product Name"] || "",
          firmName: order["Firm Name"] || "",
          quantity: toNumber(order["Quantity"]),
          quantityDelivered: toNumber(order["Delivered"]),
          pendingQty: getOrderPendingQty(order),
          typeOfTransporting: order["Type Of Transporting"] || "",
        }
      }).filter(Boolean)

      // Ensure all POs with pending quantity and eligibility appear in pending
      const checkedSplitPoIds = new Set(mergedSplits.filter(s => s.splitStatus === STATUS_CHECKED && !s.dispatchRecordId).map(s => s.poId));
      const dispatchedPoIds = new Set((dispatchData || []).map(d => d.po_id).filter(Boolean));

      (orderData || []).forEach(order => {
        const totalQty = toNumber(order["Quantity"]);
        const deliveredQty = toNumber(order["Delivered"]);
        const pendingQty = getOrderPendingQty(order);
        
        const isEligible = order.logistics_status === "Approved" || dispatchedPoIds.has(order.id);
        
        if (pendingQty > 0 && isEligible && !checkedSplitPoIds.has(order.id)) {
          mergedSplits.push({
            id: `synthetic_${order.id}`,
            poId: order.id,
            planId: order.approved_logistics_plan_id || null,
            splitStatus: STATUS_CHECKED,
            dispatchRecordId: null,
            allocatedQty: pendingQty,
            transporterName: order["Type Of Transporting"] || "—",
            transporterRate: "",
            rate: order["Rate Of Material"] || "",
            totalPOValue: order["Total PO Basic Value"] || "",
            freight: order["Freight"] || "",
            freightAmount: toNumber(order["Freight Amount"]),
            partyPODate: order["Party PO Date"] || "",
            paymentToBeTaken: order["Payment to Be Taken"] || "",
            gstNumber: order["Gst Number"] || "",
            contactPersonName: order["Contact Person Name"] || "",
            address: order["Address"] || "",
            specificConcern: order["Specific Concern"] || "",
            checkDeliveryActual: order.check_delivery_actual || "",
            rawDate: order.check_delivery_actual || order["Party PO Date"] || null,
            doNumber: order["DO-Delivery Order No."] || "",
            partyPONumber: order["PARTY PO NO (As Per Po Exact)"] || "",
            partyName: order["Party Names"] || "",
            productName: order["Product Name"] || "",
            firmName: order["Firm Name"] || "",
            quantity: totalQty,
            quantityDelivered: deliveredQty,
            pendingQty: pendingQty,
            typeOfTransporting: order["Type Of Transporting"] || "",
          });
        }
      });

      setSplitRows(mergedSplits)

      setDispatchHistory([
        ...(dispatchData || [])
          .filter((row) => {
            // orderMap is already firm-scoped (built from the firm-filtered orderQuery above).
            // Without this, a firm-restricted user's History tab would show every firm's
            // dispatch records, since the DISPATCH query itself isn't firm-filtered.
            return row.po_id && orderMap.has(row.po_id)
          })
          .map((row) => {
          const order = row.po_id ? orderMap.get(row.po_id) : null
          return {
            id: row.id,
            type: "dispatch",
            status: "Dispatched",
            dSrNumber: row["D-Sr Number"] || "",
            deliveryOrderNo: row["Delivery Order No."] || order?.["DO-Delivery Order No."] || "",
            partyPONumber: order?.["PARTY PO NO (As Per Po Exact)"] || "",
            partyName: row["Party Name"] || order?.["Party Names"] || "",
            productName: row["Product Name"] || order?.["Product Name"] || "",
            qtyToBeDispatched: row["Qty To Be Dispatched"] || 0,
            allocatedQty: (() => {
              // Exact match by dispatch_record_id or split_id link
              const split = (allSplitsDataInit || []).find(s => 
                (row.id && String(s.dispatch_record_id) === String(row.id)) ||
                (row.split_id && String(s.id) === String(row.split_id))
              )
              return split ? parseFloat(split.allocated_qty) : (parseFloat(row["Qty To Be Dispatched"]) || 0)
            })(),
            quantity: toNumber(order?.["Quantity"]),
            quantityDelivered: toNumber(order?.["Delivered"]),
            pendingQty: getOrderPendingQty(order),
            transporterName: row["Transporter Name"] || "",
            dateOfDispatch: formatDate(row["Date Of Dispatch"]),
            rawDateOfDispatch: row["Date Of Dispatch"] || row["Timestamp"] || null,
            timestamp: formatDate(row["Timestamp"]),
            rawTimestamp: row["Timestamp"] || null,
            firmName: order?.["Firm Name"] || "",
            partyPODate: order?.["Party PO Date"] || "",
            rate: order?.["Rate Of Material"] || "",
            totalPOValue: order?.["Total PO Basic Value"] || "",
            freight: order?.["Freight"] || "",
            freightAmount: parseFloat(order?.["Freight Amount"]) || 0,
            typeOfTransporting: row["Type Of Transporting"] || order?.["Type Of Transporting"] || "",
            paymentToBeTaken: order?.["Payment to Be Taken"] || "",
            gstNumber: order?.["Gst Number"] || "",
            contactPersonName: order?.["Contact Person Name"] || "",
            address: order?.["Address"] || "",
            specificConcern: order?.["Specific Concern"] || "",
          }
        }),
        ...(orderData || []).filter(o => o.logistics_status === "Order Cancelled").map(order => ({
          id: `cancelled_${order.id}`,
          type: "cancelled",
          status: "Order Cancelled",
          dSrNumber: "—",
          deliveryOrderNo: order["DO-Delivery Order No."] || "—",
          partyPONumber: order["PARTY PO NO (As Per Po Exact)"] || "",
          partyName: order["Party Names"] || "",
          productName: order["Product Name"] || "",
          qtyToBeDispatched: order["Quantity"] || 0,
          quantity: toNumber(order["Quantity"]),
          quantityDelivered: toNumber(order["Delivered"]),
          pendingQty: getOrderPendingQty(order),
          transporterName: "—",
          dateOfDispatch: formatDate(order.order_cancelled_at),
          rawDateOfDispatch: order.order_cancelled_at || null,
          timestamp: formatDate(order.order_cancelled_at),
          rawTimestamp: order.order_cancelled_at || null,
          firmName: order["Firm Name"] || "",
          partyPODate: order["Party PO Date"] || "",
          rate: order["Rate Of Material"] || "",
          totalPOValue: order["Total PO Basic Value"] || "",
          freight: order["Freight"] || "",
          freightAmount: parseFloat(order["Freight Amount"]) || 0,
          typeOfTransporting: order["Type Of Transporting"] || "",
          paymentToBeTaken: order["Payment to Be Taken"] || "",
          gstNumber: order["Gst Number"] || "",
          contactPersonName: order["Contact Person Name"] || "",
          address: order["Address"] || "",
          specificConcern: order["Specific Concern"] || "",
        }))
      ].sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0)))

      // Dashboard
      const splitsByPoId = new Map()
      ;(allSplitsData || []).forEach((s) => {
        if (!splitsByPoId.has(s.po_id)) splitsByPoId.set(s.po_id, [])
        splitsByPoId.get(s.po_id).push(s)
      })
      const dispatchesByPoId = new Map()
      ;(dispatchData || []).forEach((d) => {
        if (d.po_id) {
          if (!dispatchesByPoId.has(d.po_id)) dispatchesByPoId.set(d.po_id, [])
          dispatchesByPoId.get(d.po_id).push(d)
        }
      })
      const poGroupMap = new Map()
      for (const order of orderMap.values()) {
        const key = order["PARTY PO NO (As Per Po Exact)"] || `__no_po_${order.id}`
        if (!poGroupMap.has(key)) poGroupMap.set(key, { poNumber: order["PARTY PO NO (As Per Po Exact)"] || "—", partyName: order["Party Names"] || "", firmName: order["Firm Name"] || "", orders: [] })
        poGroupMap.get(key).orders.push(order)
      }
      const dash = []
      for (const group of poGroupMap.values()) {
        const isCancelled = group.orders.some(o => o.logistics_status === "Order Cancelled")
        if (isCancelled) continue

        const receivedAccountsDone = group.orders.every(o => o["Actual 2"] && String(o["Actual 2"]).trim() !== "")
        if (!receivedAccountsDone) continue

        const totalQty = group.orders.reduce((s, o) => s + (Number(o.Quantity) || 0), 0)
        const deliveredQty = group.orders.reduce((s, o) => s + (Number(o.Delivered) || 0), 0)
        const orderStages = group.orders.map((o) => getOrderRowStage(o, splitsByPoId.get(o.id) || [], dispatchesByPoId.get(o.id) || []))
        const minStageIdx = Math.min(...orderStages.map((s) => STAGE_KEYS.indexOf(s)))
        dash.push({ ...group, totalQty, deliveredQty, pendingQty: Math.max(0, totalQty - deliveredQty), currentStage: STAGE_KEYS[Math.max(0, minStageIdx)], orderStages, maxOrderId: Math.max(...group.orders.map((o) => o.id)) })
      }
      dash.sort((a, b) => b.maxOrderId - a.maxOrderId)
      setDashboardGroups(dash)
    } catch (error) {
      console.error("Fetch error:", error)
      toast({ title: "Error loading data", description: error.message, variant: "destructive" })
    } finally {
      setLoading(false)
      fetchInProgress.current = false
    }
  }, [toast, user])

  useEffect(() => { fetchData() }, [fetchData])

  // Derived
  const pendingRows = useMemo(() => splitRows.filter((r) => r.splitStatus === STATUS_CHECKED && !r.dispatchRecordId), [splitRows])
  
  const firmOptions = useMemo(() => {
    const allFirms = new Set()
    pendingRows.forEach(r => r.firmName && allFirms.add(r.firmName))
    dashboardGroups.forEach(g => g.firmName && allFirms.add(g.firmName))
    dispatchHistory.forEach(r => r.firmName && allFirms.add(r.firmName))
    return ["all", ...Array.from(allFirms).sort()]
  }, [pendingRows, dashboardGroups, dispatchHistory])

  const partyOptions = useMemo(() => {
    const allParties = new Set()
    pendingRows.forEach(r => r.partyName && allParties.add(r.partyName))
    dashboardGroups.forEach(g => g.partyName && allParties.add(g.partyName))
    dispatchHistory.forEach(r => r.partyName && allParties.add(r.partyName))
    return ["all", ...Array.from(allParties).sort()]
  }, [pendingRows, dashboardGroups, dispatchHistory])

  const productOptions = useMemo(() => {
    const allProducts = new Set()
    pendingRows.forEach(r => r.productName && allProducts.add(r.productName))
    dashboardGroups.forEach(g => (g.orders || []).forEach(o => o["Product Name"] && allProducts.add(o["Product Name"])))
    dispatchHistory.forEach(r => r.productName && allProducts.add(r.productName))
    return ["all", ...Array.from(allProducts).sort()]
  }, [pendingRows, dashboardGroups, dispatchHistory])

  useEffect(() => { updateCount("Dispatch Planning", pendingRows.length) }, [pendingRows.length, updateCount])

  const displayRows = useMemo(() => {
    let source = activeTab === "pending" ? pendingRows : dispatchHistory
    
    if (filterFirm !== "all") {
      source = source.filter(row => row.firmName === filterFirm)
    }
    if (filterParty !== "all") {
      source = source.filter(row => row.partyName === filterParty)
    }
    if (filterProduct !== "all") {
      source = source.filter(row => row.productName === filterProduct)
    }
    if (filterDateFrom || filterDateTo) {
      source = source.filter(row => {
        const dVal = row.rawDateOfDispatch || row.dateOfDispatch || row.timestamp || row.rawDate || row.partyPODate
        return isDateInRange(dVal, filterDateFrom, filterDateTo)
      })
    }

    if (!searchTerm.trim()) return source
    const term = searchTerm.toLowerCase()
    return source.filter((row) => Object.values(row).some((v) => v?.toString().toLowerCase().includes(term)))
  }, [activeTab, dispatchHistory, pendingRows, searchTerm, filterFirm, filterParty, filterProduct, filterDateFrom, filterDateTo])

  const groupedDisplayRows = useMemo(() => groupRowsByPo(displayRows), [displayRows])

  const filteredDashboard = useMemo(() => {
    // Only POs with actionable pending splits (dispatchable) remain visible
    let result = dashboardGroups.filter(g => pendingRows.some(r => r.partyPONumber === g.poNumber))
    
    if (filterFirm !== "all") {
      result = result.filter(g => g.firmName === filterFirm)
    }
    if (filterParty !== "all") {
      result = result.filter(g => g.partyName === filterParty)
    }
    if (filterProduct !== "all") {
      result = result.filter(g => (g.orders || []).some(o => o["Product Name"] === filterProduct))
    }
    if (filterDateFrom || filterDateTo) {
      result = result.filter(g => {
        return (g.orders || []).some(o => {
          const dVal = o["Party PO Date"] || o["Actual 4"] || o["Timestamp"] || o.check_delivery_actual
          return isDateInRange(dVal, filterDateFrom, filterDateTo)
        })
      })
    }

    if (!searchTerm.trim()) return result
    const term = searchTerm.toLowerCase()
    return result.filter((g) => g.poNumber.toLowerCase().includes(term) || g.partyName.toLowerCase().includes(term) || g.firmName.toLowerCase().includes(term))
  }, [dashboardGroups, searchTerm, pendingRows, filterFirm, filterParty, filterProduct, filterDateFrom, filterDateTo])

  const currentTabQtyLabel = useMemo(() => {
    if (activeTab === "pending") return "Total Pending Qty"
    return "Total Dispatched Qty"
  }, [activeTab])

  const currentTabQty = useMemo(() => {
    if (activeTab === "overview") {
      return filteredDashboard.reduce((sum, g) => {
        if (filterProduct !== "all") {
          const prodDelivered = (g.orders || [])
            .filter((o) => o["Product Name"] === filterProduct)
            .reduce((s, o) => s + (toNumber(o.Delivered) || 0), 0)
          return sum + prodDelivered
        }
        return sum + (toNumber(g.deliveredQty) || 0)
      }, 0)
    }

    if (activeTab === "pending") {
      return displayRows.reduce((sum, r) => sum + (toNumber(r.allocatedQty) || 0), 0)
    }

    // history tab
    return displayRows
      .filter((r) => r.type !== "cancelled")
      .reduce((sum, r) => sum + (toNumber(r.qtyToBeDispatched) || 0), 0)
  }, [activeTab, filteredDashboard, displayRows, filterProduct])

  const stageCounts = useMemo(() => {
    const c = {}
    for (const g of filteredDashboard) c[g.currentStage] = (c[g.currentStage] || 0) + 1
    return c
  }, [filteredDashboard])

  const toggleExpand = (poNumber) => setExpandedPOs((prev) => { const n = new Set(prev); n.has(poNumber) ? n.delete(poNumber) : n.add(poNumber); return n })

  const handleExport = () => {
    const dataToExport = activeTab === "overview" ? dashboardGroups : displayRows
    exportToExcel(dataToExport, `DispatchPlanning_${activeTab}`)
  }

  // ── D-Sr number generation ───────────────────────────────────────────────────
  // Generated via an atomic DB counter (next_d_sr_number RPC) instead of scanning every
  // existing "D-Sr Number" client-side and computing +1. That approach could hand out the
  // same number to two dispatches created around the same time — the resulting duplicate
  // D-Sr Number then made downstream pages (TC, Bilty Update) mismatch or silently drop data
  // between two unrelated dispatch lines that happened to share it.
  const generateDSrNumbers = async (count) => {
    const results = []
    for (let i = 0; i < count; i++) {
      const { data, error } = await supabase.rpc("next_d_sr_number")
      if (error) throw error
      results.push(data)
    }
    return results
  }

  // ── Modal: open group ────────────────────────────────────────────────────────
  const handleOpenGroup = (group) => {
    setSelectedGroup(group)
    setDispatchLines(
      group.rows.map((row) => ({
        splitId: row.id,
        planId: row.planId,
        poId: row.poId,
        doNumber: row.doNumber,
        partyName: row.partyName,
        productName: row.productName,
        transporterName: row.transporterName,
        transporterRate: row.transporterRate,
        rateType: row.rateType,
        allocatedQty: row.allocatedQty,
        quantityDelivered: row.quantityDelivered || 0,
        quantity: row.quantity,
        pendingQty: row.pendingQty,
        dispatchQty: "",
        included: true, // can be toggled off to skip this row
      }))
    )
    setCommonForm({
      typeOfTransporting: group.rows[0]?.typeOfTransporting || "",
      dateOfDispatch: "",
      testCertificateMade: "Yes",
      testCertificateFile: null,
    })
  }

  const handleClose = () => {
    setSelectedGroup(null)
    setDispatchLines([])
    setCommonForm({ typeOfTransporting: "", dateOfDispatch: "", testCertificateMade: "Yes", testCertificateFile: null })
  }

  const handleCancelOrder = (group) => {
    setCancelGroup(group)
    setCancelReason("")
  }

  const handleCloseCancelModal = () => {
    setCancelGroup(null)
    setCancelReason("")
  }

  const handleConfirmCancel = async () => {
    if (!cancelGroup) return
    if (!cancelReason.trim()) {
      toast({ title: "Reason required", description: "Please enter a reason for cancellation.", variant: "destructive" })
      return
    }

    try {
      setSubmitting(true)
      const items = cancelGroup.orders || cancelGroup.rows || []
      const poIds = [...new Set(items.map((o) => o.poId || o.id))].filter(Boolean)

      if (poIds.length === 0) {
        toast({ title: "Cancel failed", description: "No valid order IDs found.", variant: "destructive" })
        return
      }

      // Update ORDER RECEIPT
      const { error: orErr } = await supabase
        .from("ORDER RECEIPT")
        .update({
          logistics_status: "Order Cancelled",
          order_cancelled_at: getISTTimestamp(),
          order_cancelled_by: user?.Username || user?.username || "Unknown",
          order_cancelled_reason: cancelReason.trim(),
        })
        .in("id", poIds)

      if (orErr) throw orErr

      // Mark any pending plans/splits as rejected
      await supabase.from("po_logistics_plans").update({ status: "Rejected" }).in("po_id", poIds)
      await supabase.from("po_logistics_splits").update({ status: "Rejected" }).in("po_id", poIds)

      toast({
        title: "Order Cancelled",
        description: `PO ${cancelGroup.poNumber} has been marked as cancelled.`,
        className: "bg-red-50 text-red-800 border-red-200"
      })
      handleCloseCancelModal()
      fetchData()
    } catch (err) {
      console.error("Cancel error:", err)
      toast({ title: "Error", description: err.message, variant: "destructive" })
    } finally {
      setSubmitting(false)
    }
  }

  const updateLineQty = (idx, value) =>
    setDispatchLines((prev) => {
      const n = [...prev]
      // Keep value as a raw string so decimals/trailing zeros are typable.
      // Filter out negative values to match min="0".
      let qty = value
      if (qty !== "") {
        if (qty.startsWith("-")) {
          qty = ""
        } else {
          const parsed = parseFloat(qty)
          if (!isNaN(parsed)) {
            const maxQty = getLineDispatchableQty(n[idx])
            if (parsed > maxQty) {
              qty = String(maxQty)
            } else if (parsed < 0) {
              qty = "0"
            }
          }
        }
      }
      n[idx] = { ...n[idx], dispatchQty: qty }
      return n
    })

  const toggleLine = (idx) =>
    setDispatchLines((prev) => { const n = [...prev]; n[idx] = { ...n[idx], included: !n[idx].included }; return n })

  // ── Modal: submit all rows ───────────────────────────────────────────────────
  const handleSubmit = async () => {
    const activeLines = dispatchLines.filter((l) => l.included)

    // Validate at least one row is included
    if (activeLines.length === 0) {
      toast({ variant: "destructive", title: "Validation", description: "At least one product must be included in the dispatch." }); return
    }
    // Validate common form
    if (!commonForm.typeOfTransporting) {
      toast({ variant: "destructive", title: "Validation", description: "Transporter Type is required." }); return
    }
    if (!commonForm.dateOfDispatch) {
      toast({ variant: "destructive", title: "Validation", description: "Dispatch Date is required." }); return
    }
    // Validate per-row quantities (only included rows)
    for (const line of activeLines) {
      const qty = parseFloat(line.dispatchQty) || 0
      if (qty <= 0) {
        toast({ variant: "destructive", title: "Validation", description: `Dispatch qty must be > 0 for "${line.productName}".` }); return
      }
      const maxDispatchable = getLineDispatchableQty(line)
      if (qty > maxDispatchable + 0.0001) {
        toast({ variant: "destructive", title: "Validation", description: `Dispatch qty for "${line.productName}" cannot exceed pending qty (${maxDispatchable}).` }); return
      }
    }

    try {
      setSubmitting(true)
      const timestamp = getISTTimestamp()

      // Generate sequential D-Sr numbers upfront (only for active lines)
      const dSrNumbers = await generateDSrNumbers(activeLines.length)

      // Group active lines by poId to avoid race conditions when updating the same ORDER RECEIPT
      const linesByPo = {}
      for (let i = 0; i < activeLines.length; i++) {
        const line = activeLines[i]
        if (!linesByPo[line.poId]) linesByPo[line.poId] = []
        linesByPo[line.poId].push({ ...line, dSrIdx: i })
      }

      // Step 1: Validate and update ORDER RECEIPT for each unique PO sequentially
      for (const poId of Object.keys(linesByPo)) {
        const lines = linesByPo[poId]
        const totalDispatchQtyForPo = lines.reduce((sum, l) => sum + (parseFloat(l.dispatchQty) || 0), 0)

        // Fetch latest order state
        const { data: latestOrder, error: loErr } = await supabase
          .from("ORDER RECEIPT")
          .select('id, "Quantity", "Delivered", "Pending Qty"')
          .eq("id", poId)
          .single()
        if (loErr) throw loErr

        const latestDelivered = toNumber(latestOrder?.Delivered)
        const totalQty = toNumber(latestOrder?.Quantity)
        const latestPending = getOrderPendingQty(latestOrder)
        if (totalDispatchQtyForPo > latestPending + 0.0001) {
          throw new Error(`Total dispatch quantity (${totalDispatchQtyForPo}) for this batch exceeds the current pending quantity (${latestPending}) for this PO.`)
        }

        // Update ORDER RECEIPT
        const newDelivered = latestDelivered + totalDispatchQtyForPo
        const newPending = Math.max(0, totalQty - newDelivered)
        const orderUpdate = { Delivered: newDelivered, "Pending Qty": newPending }
        if (newPending <= 0.01) orderUpdate["Actual 4"] = timestamp

        const { error: orErr } = await supabase.from("ORDER RECEIPT").update(orderUpdate).eq("id", poId)
        if (orErr) throw orErr
      }

      // Step 2: Insert DISPATCH rows and update po_logistics_splits
      await Promise.all(
        activeLines.map(async (line, idx) => {
          const dispatchQty = parseFloat(line.dispatchQty) || 0

          let finalSplitId = line.splitId;
          let finalPlanId = line.planId;

          if (String(finalSplitId).startsWith("synthetic_")) {
            if (!finalPlanId) {
              const { data: plan, error: planErr } = await supabase.from("po_logistics_plans").insert([{ po_id: line.poId, mode: "single", status: "Approved", created_by: "Auto Generated" }]).select("id").single();
              if (planErr) throw planErr;
              finalPlanId = plan.id;
              await supabase.from("ORDER RECEIPT").update({ logistics_status: "Approved", approved_logistics_plan_id: finalPlanId }).eq("id", line.poId);
            }
            const { data: newSplit, error: nsErr } = await supabase.from("po_logistics_splits").insert([{
              plan_id: finalPlanId,
              po_id: line.poId,
              transporter_name: line.transporterName || commonForm.typeOfTransporting || "—",
              allocated_qty: getLineDispatchableQty(line),
              status: STATUS_CHECKED,
            }]).select("id").single();
            if (nsErr) throw nsErr;
            finalSplitId = newSplit.id;
          }

          // Insert DISPATCH row
          const { data: inserted, error: dispErr } = await supabase
            .from("DISPATCH")
            .insert([{
              Timestamp: timestamp,
              "D-Sr Number": dSrNumbers[idx],
              "Delivery Order No.": line.doNumber,
              "Party Name": line.partyName,
              "Product Name": line.productName,
              "Qty To Be Dispatched": dispatchQty,
              "Type Of Transporting": commonForm.typeOfTransporting,
              "Date Of Dispatch": commonForm.dateOfDispatch,
              "Transporter Name": line.transporterName,
              "TC Required": commonForm.testCertificateMade,
              po_id: line.poId,
              logistics_plan_id: finalPlanId,
              logistics_split_id: finalSplitId,
            }])
            .select("id")
            .single()
          if (dispErr) throw dispErr

          // Update split → Dispatched
          const { error: splitErr } = await supabase
            .from("po_logistics_splits")
            .update({ status: STATUS_DISPATCHED, dispatch_record_id: inserted.id, allocated_qty: dispatchQty })
            .eq("id", finalSplitId)
          if (splitErr) throw splitErr

          // If partial dispatch, create a new Checked split for the remaining qty
          const remainingQty = getLineDispatchableQty(line) - dispatchQty
          if (remainingQty > 0.001) {
            const { error: remainErr } = await supabase
              .from("po_logistics_splits")
              .insert([{
                plan_id: finalPlanId,
                po_id: line.poId,
                transporter_name: line.transporterName,
                allocated_qty: remainingQty,
                status: STATUS_CHECKED,
                rate: parseFloat(line.transporterRate) || null,
                vehicle_details: line.rateType || null,
              }])
            if (remainErr) throw remainErr
          }
        })
      )

      toast({ title: "Dispatched", description: `${activeLines.length} record${activeLines.length > 1 ? "s" : ""} dispatched (${dSrNumbers.join(", ")}).` })
      handleClose()
      await fetchData()
    } catch (error) {
      console.error("Dispatch error:", error)
      toast({ variant: "destructive", title: "Error", description: error.message })
    } finally {
      setSubmitting(false)
    }
  }

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[400px] space-y-4">
        <Loader2 className="w-12 h-12 animate-spin text-blue-600" />
        <span className="text-gray-600">Loading dispatch planning rows...</span>
      </div>
    )
  }

  // ── Sub-components ────────────────────────────────────────────────────────────
  const renderOrderDetails = (order, meta) => {
    return (
      <div className="space-y-4 p-4 bg-white rounded-lg border border-gray-200 shadow-sm">
        <div className="flex justify-between items-center mb-2 pb-2 border-b">
           <h4 className="font-semibold text-sm text-gray-800 flex items-center gap-2">
             <PackageCheck className="w-4 h-4 text-blue-600" />
             DO: {order["DO-Delivery Order No."] || "—"}
           </h4>
           <div className="flex gap-4 items-center">
             <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs ${meta.bg} ${meta.text}`}><span className={`w-1.5 h-1.5 rounded-full ${meta.dot}`} />{meta.label}</span>
           </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
          <div className="space-y-2">
            <h5 className="font-medium text-xs text-gray-500 uppercase tracking-wider">Product Info</h5>
            <div className="space-y-1 text-sm">
              <div className="flex justify-between border-b pb-1">
                <span className="text-gray-600">Product:</span><span className="font-medium text-right">{order["Product Name"]}</span>
              </div>
              <div className="flex justify-between border-b pb-1">
                <span className="text-gray-600">Total Qty:</span><span className="font-medium text-right">{order.Quantity}</span>
              </div>
              <div className="flex justify-between border-b pb-1">
                <span className="text-gray-600">Dispatch Qty:</span><span className="font-medium text-right text-green-700">{order.Delivered || 0}</span>
              </div>
              <div className="flex justify-between border-b pb-1">
                <span className="text-gray-600">Pending Qty:</span><span className="font-medium text-right text-amber-600">{order["Pending Qty"] != null ? order["Pending Qty"] : Math.max(0, (Number(order.Quantity) || 0) - (Number(order.Delivered) || 0))}</span>
              </div>
              <div className="flex justify-between border-b pb-1">
                <span className="text-gray-600">Rate:</span><span className="font-medium text-right">₹{Number(order["Rate Of Material"] || 0).toLocaleString()}</span>
              </div>
              <div className="flex justify-between border-b pb-1">
                <span className="text-gray-600">Transporter Type:</span><span className="font-medium text-right">{order["Type Of Transporting"]}</span>
              </div>
              {order["Freight"]?.toString().trim().toLowerCase() === "yes" && Number(order["Freight Amount"]) > 0 && (
                <div className="flex justify-between border-b pb-1">
                  <span className="text-gray-600">Freight Amount:</span><span className="font-medium text-right text-green-700">₹{Number(order["Freight Amount"]).toLocaleString()}</span>
                </div>
              )}
            </div>
          </div>

          <div className="space-y-2">
            <h5 className="font-medium text-xs text-gray-500 uppercase tracking-wider">Technical Specs</h5>
            <div className="space-y-1 text-sm">
              <div className="flex justify-between border-b pb-1">
                <span className="text-gray-600">Alumina %:</span><span className="font-medium text-right">{order["Alumina%"]}</span>
              </div>
              <div className="flex justify-between border-b pb-1">
                <span className="text-gray-600">Iron %:</span><span className="font-medium text-right">{order["Iron%"]}</span>
              </div>
              <div className="flex justify-between border-b pb-1">
                <span className="text-gray-600">Measurement:</span><span className="font-medium text-right">{order["Type Of Measurement"]}</span>
              </div>
              <div className="flex justify-between border-b pb-1">
                <span className="text-gray-600">Application:</span><span className="font-medium text-right">{order["Type Of Application"]}</span>
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <h5 className="font-medium text-xs text-gray-500 uppercase tracking-wider">Payment & Party</h5>
            <div className="space-y-1 text-sm">
              <div className="flex justify-between border-b pb-1">
                <span className="text-gray-600">Total Value:</span><span className="font-bold text-green-600 text-right">₹{Number(order["Total PO Basic Value"] || 0).toLocaleString()}</span>
              </div>
              <div className="flex justify-between border-b pb-1">
                <span className="text-gray-600">Advance:</span><span className="font-medium text-right">₹{Number(order["Advance"] || 0).toLocaleString()}</span>
              </div>
              <div className="flex justify-between border-b pb-1">
                <span className="text-gray-600">Retention:</span><span className="font-medium text-right">{order["Retention Percentage"]}%</span>
              </div>
              <div className="flex justify-between border-b pb-1">
                <span className="text-gray-600">GST:</span><span className="font-medium text-right">{order["Gst Number"]}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    )
  }

  const StageProgressBar = ({ currentStage }) => {
    const idx = STAGE_KEYS.indexOf(currentStage)
    return (
      <div className="flex gap-0.5 items-center">
        {STAGES.map((s, i) => (
          <div key={s.key} title={s.label} className={`h-2 rounded-full transition-all ${i <= idx ? s.dot : "bg-gray-200"}`} style={{ width: i <= idx ? "10px" : "6px" }} />
        ))}
      </div>
    )
  }

  const StageBadge = ({ stageKey }) => {
    const meta = getStageMeta(stageKey)
    return (
      <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-medium ${meta.bg} ${meta.text}`}>
        <span className={`w-1.5 h-1.5 rounded-full ${meta.dot}`} />
        {meta.label}
      </span>
    )
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Dispatch Planning</h1>
          <p className="text-gray-600">Plan and dispatch approved logistics splits per PO</p>
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card className="bg-blue-50 border-blue-100 shadow-sm">
          <CardContent className="p-6 flex justify-between items-center">
            <div><p className="text-sm font-medium text-blue-600">Total Splits</p><div className="text-2xl font-bold text-blue-900">{splitRows.length}</div></div>
            <div className="h-10 w-10 bg-blue-500 rounded-full flex items-center justify-center text-white"><FileText className="h-6 w-6" /></div>
          </CardContent>
        </Card>
        <Card className="bg-amber-50 border-amber-100 shadow-sm">
          <CardContent className="p-6 flex justify-between items-center">
            <div><p className="text-sm font-medium text-amber-600">Pending Dispatch</p><div className="text-2xl font-bold text-amber-900">{pendingRows.length}</div></div>
            <div className="h-10 w-10 bg-amber-500 rounded-full flex items-center justify-center text-white"><Truck className="h-6 w-6" /></div>
          </CardContent>
        </Card>
        <Card className="bg-green-50 border-green-100 shadow-sm">
          <CardContent className="p-6 flex justify-between items-center">
            <div><p className="text-sm font-medium text-green-600">Dispatch Records</p><div className="text-2xl font-bold text-green-900">{dispatchHistory.length}</div></div>
            <div className="h-10 w-10 bg-green-500 rounded-full flex items-center justify-center text-white"><CheckCircle2 className="h-6 w-6" /></div>
          </CardContent>
        </Card>
      </div>

      {/* Search + Tabs */}
      <div className="bg-white border rounded-md shadow-sm p-4 space-y-4">
        <div className="flex flex-col md:flex-row gap-4">
          <div className="flex-1 relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 w-4 h-4" />
            <Input 
              placeholder={activeTab === "overview" ? "Search PO, party or firm..." : "Search rows..."} 
              value={searchTerm} 
              onChange={(e) => setSearchTerm(e.target.value)} 
              className="pl-10 h-10 w-full" 
            />
          </div>

          <Select value={filterFirm} onValueChange={setFilterFirm}>
            <SelectTrigger className="h-10 w-[180px]">
              <Building className="w-4 h-4 mr-2" />
              <SelectValue placeholder="Firm" />
            </SelectTrigger>
            <SelectContent>
              {firmOptions.map(firm => (
                <SelectItem key={firm} value={firm}>
                  {firm === "all" ? "All Firms" : firm}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select value={filterParty} onValueChange={setFilterParty}>
            <SelectTrigger className="h-10 w-[180px]">
              <User className="w-4 h-4 mr-2" />
              <SelectValue placeholder="Party" />
            </SelectTrigger>
            <SelectContent>
              {partyOptions.map(party => (
                <SelectItem key={party} value={party}>
                  {party === "all" ? "All Parties" : party}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select value={filterProduct} onValueChange={setFilterProduct}>
            <SelectTrigger className="h-10 w-[180px]">
              <Package className="w-4 h-4 mr-2" />
              <SelectValue placeholder="Product" />
            </SelectTrigger>
            <SelectContent>
              {productOptions.map(product => (
                <SelectItem key={product} value={product}>
                  {product === "all" ? "All Products" : product}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <div className="flex items-center gap-1 bg-white border rounded-md px-2 h-10 shadow-sm">
            <Calendar className="w-4 h-4 text-gray-400 shrink-0 mr-1" />
            <Input
              type="date"
              value={filterDateFrom}
              onChange={(e) => setFilterDateFrom(e.target.value)}
              className="h-8 w-[130px] border-none p-0 text-xs focus-visible:ring-0 focus-visible:ring-offset-0"
              title="From Date"
            />
            <span className="text-gray-400 text-xs shrink-0">–</span>
            <Input
              type="date"
              value={filterDateTo}
              onChange={(e) => setFilterDateTo(e.target.value)}
              className="h-8 w-[130px] border-none p-0 text-xs focus-visible:ring-0 focus-visible:ring-offset-0"
              title="To Date"
            />
            {(filterDateFrom || filterDateTo) && (
              <button
                onClick={() => { setFilterDateFrom(""); setFilterDateTo(""); }}
                className="text-gray-400 hover:text-gray-700 p-0.5 ml-1"
                title="Clear dates"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <Button onClick={fetchData} variant="outline" className="h-10 px-3" disabled={loading || submitting}>
              <Loader2 className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
            </Button>
            <Button onClick={handleExport} variant="outline" className="h-10 px-3 flex items-center gap-2">
              <Download className="w-4 h-4" />
              Export
            </Button>
          </div>
        </div>

        <div className="mt-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div className="flex bg-gray-100 p-1 rounded-md w-fit gap-1">
            {[
              { key: "overview", label: `PO Overview (${dashboardGroups.length})`, icon: <LayoutDashboard className="w-3.5 h-3.5" /> },
              { key: "pending", label: `Pending Dispatch (${pendingRows.length})`, icon: <Truck className="w-3.5 h-3.5" /> },
              { key: "history", label: `History (${dispatchHistory.length})` },
            ].map((tab) => (
              <button key={tab.key} onClick={() => setActiveTab(tab.key)}
                className={`flex items-center gap-1.5 py-1.5 px-4 text-sm font-medium rounded-sm transition-all ${activeTab === tab.key ? "bg-white text-gray-900 shadow-sm" : "text-gray-600 hover:text-gray-900"}`}>
                {tab.icon}{tab.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 bg-emerald-50 border border-emerald-200 px-3 py-1.5 rounded-md text-xs text-emerald-800 font-medium shrink-0">
            <PackageCheck className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{currentTabQtyLabel}:</span>
            <span className="font-bold text-emerald-900 text-sm bg-white px-2 py-0.5 rounded border border-emerald-300">
              {formatQty(currentTabQty)}
            </span>
          </div>
        </div>
      </div>

      {/* ── PO OVERVIEW ───────────────────────────────────────────────────────── */}
      {activeTab === "overview" && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {STAGES.filter((s) => stageCounts[s.key]).map((s) => (
              <div key={s.key} className={`rounded-xl border p-3 ${s.bg}`}>
                <div className={`text-xl font-bold ${s.text}`}>{stageCounts[s.key]}</div>
                <div className={`text-xs mt-0.5 ${s.text} opacity-80`}>{s.label}</div>
              </div>
            ))}
          </div>

          <div className="bg-white border rounded-md shadow-sm overflow-hidden">
          <div className="overflow-auto max-h-[calc(100vh-280px)]">
              <Table>
                <TableHeader>
                  <TableRow className="bg-gray-50">
                    <TableHead className="w-8" />
                    <TableHead>PO Number</TableHead>
                    <TableHead>Dispatch</TableHead>
                    <TableHead>Party</TableHead>
                    <TableHead>Firm</TableHead>
                    <TableHead className="text-right">Products</TableHead>
                    <TableHead className="text-right">Total Qty</TableHead>
                    <TableHead className="text-right">Dispatch Qty</TableHead>
                    <TableHead className="text-right">Pending Qty</TableHead>
                    <TableHead>Stage</TableHead>
                    <TableHead>Progress</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredDashboard.length === 0 ? (
                    <TableRow><TableCell colSpan={12} className="text-center py-8 text-gray-500">No POs found.</TableCell></TableRow>
                  ) : filteredDashboard.map((group) => {
                    const isExpanded = expandedPOs.has(group.poNumber)
                    return (
                      <Fragment key={group.poNumber}>
                        <TableRow className="hover:bg-gray-50 cursor-pointer" onClick={() => toggleExpand(group.poNumber)}>
                          <TableCell className="text-gray-400">{isExpanded ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}</TableCell>
                          <TableCell className="font-semibold text-slate-900 text-sm">
                            {group.poNumber}
                          </TableCell>
                          <TableCell onClick={(e) => e.stopPropagation()}>
                            {(() => {
                              const poPendingSplits = pendingRows.filter(r => r.partyPONumber === group.poNumber)
                              const pendingGroup = { key: `__po_group_${group.poNumber}`, poNumber: group.poNumber, partyName: group.partyName, rows: poPendingSplits }
                              return poPendingSplits.length > 0 && (
                                <Button size="sm" onClick={() => handleOpenGroup(pendingGroup)} className="bg-blue-600 hover:bg-blue-700 h-8 px-3 text-xs shrink-0 shadow-sm" disabled={submitting}>
                                  <Truck className="w-3.5 h-3.5 mr-1.5" />
                                  Dispatch
                                </Button>
                              )
                            })()}
                          </TableCell>
                          <TableCell className="text-sm text-slate-700">{group.partyName}</TableCell>
                          <TableCell className="text-sm text-slate-600">{group.firmName}</TableCell>
                          <TableCell className="text-sm text-right text-slate-600">{group.orders.length}</TableCell>
                          <TableCell className="text-sm text-right font-medium">{group.totalQty}</TableCell>
                          <TableCell className="text-sm text-right text-green-700 font-medium">{group.deliveredQty}</TableCell>
                          <TableCell className="text-sm text-right"><span className={`font-medium ${group.pendingQty > 0 ? "text-amber-600" : "text-green-600"}`}>{group.pendingQty}</span></TableCell>
                          <TableCell><StageBadge stageKey={group.currentStage} /></TableCell>
                          <TableCell>
                            <StageProgressBar currentStage={group.currentStage} />
                            <p className="text-xs text-gray-400 mt-1">Step {STAGE_KEYS.indexOf(group.currentStage) + 1} of {STAGES.length}</p>
                          </TableCell>
                          <TableCell className="text-right">
                            <div className="flex justify-end gap-2" onClick={(e) => e.stopPropagation()}>
                              <Button size="sm" onClick={() => handleCancelOrder(group)} variant="destructive" className="h-8 px-3 text-xs shrink-0 shadow-sm" disabled={submitting}>
                                <XCircle className="w-3.5 h-3.5 mr-1.5" />
                                Cancel
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                        {isExpanded && (
                          <TableRow>
                            <TableCell colSpan={12} className="bg-slate-50/50 p-4 border-b border-gray-200">
                              <div className="space-y-3">
                                {group.orders.map((order, idx) => {
                                  const meta = getStageMeta(group.orderStages[idx])
                                  return (
                                    <Fragment key={order.id}>
                                      {renderOrderDetails(order, meta)}
                                    </Fragment>
                                  )
                                })}
                              </div>
                            </TableCell>
                          </TableRow>
                        )}
                      </Fragment>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
          </div>
        </div>
      )}

      {/* ── PENDING / HISTORY TABS ────────────────────────────────────────────── */}
      {activeTab !== "overview" && (
        <div className="bg-white border rounded-md shadow-sm">
          <div className="overflow-auto max-h-[calc(100vh-280px)]">
            <Table>
              <TableHeader>
                <TableRow className="bg-gray-50 border-b">
                  <TableHead className="w-8" />
                  <TableHead>DO Number</TableHead>
                  <TableHead>Dispatch</TableHead>
                  <TableHead>Product</TableHead>
                  <TableHead>Transporter Type</TableHead>
                  <TableHead>Qty</TableHead>
                  {activeTab === "pending" ? <TableHead>Checked On</TableHead> : <><TableHead>D-Sr</TableHead><TableHead>Date</TableHead><TableHead>Status</TableHead></>}
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {displayRows.length === 0 ? (
                  <TableRow><TableCell colSpan={activeTab === "pending" ? 7 : 8} className="text-center py-8 text-gray-500">No rows found.</TableCell></TableRow>
                ) : groupedDisplayRows.map((group) => {
                  const isExpanded = expandedPOs.has(group.key)
                  return (
                    <Fragment key={group.key}>
                      {/* PO group header — clickable to expand + Dispatch button */}
                      <TableRow
                        className="bg-slate-50 cursor-pointer hover:bg-slate-100 transition-colors"
                        onClick={() => toggleExpand(group.key)}
                      >
                        <TableCell colSpan={activeTab === "pending" ? 7 : 8} className="px-4 py-3">
                          <div className="flex items-center gap-3">
                            <div className="flex items-center gap-2 flex-1">
                              {isExpanded
                                ? <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                                : <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                              }
                              <div className="flex flex-col">
                                <span className="text-sm font-semibold text-slate-900">PO: {group.poNumber}</span>
                                <span className="text-xs text-slate-600">{group.partyName}</span>
                              </div>
                            </div>

                            {activeTab === "pending" && (
                              <div className="mr-auto" onClick={(e) => e.stopPropagation()}>
                                <Button size="sm" onClick={() => handleOpenGroup(group)} className="bg-blue-600 hover:bg-blue-700 h-8 text-xs shrink-0 shadow-sm" disabled={submitting}>
                                  <Truck className="w-3.5 h-3.5 mr-1.5" />
                                  Dispatch
                                </Button>
                              </div>
                            )}

                            <span className="text-xs text-slate-500 ml-auto">{group.rows.length} split{group.rows.length > 1 ? "s" : ""}</span>
                          </div>
                        </TableCell>
                        {activeTab !== "pending" && (
                          <TableCell className="px-4 py-3">
                            <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium ${group.rows.some(r => r.status === 'Order Cancelled') ? 'bg-red-100 text-red-700' : 'bg-green-100 text-green-700'}`}>
                              {group.rows.some(r => r.status === 'Order Cancelled') ? 'Cancelled' : 'Dispatched'}
                            </span>
                          </TableCell>
                        )}
                        <TableCell className="px-4 py-3 text-right">
                          {activeTab === "pending" && (
                            <div className="flex justify-end gap-2" onClick={(e) => e.stopPropagation()}>
                              <Button size="sm" onClick={() => handleCancelOrder(group)} variant="destructive" className="h-8 text-xs shrink-0 shadow-sm" disabled={submitting}>
                                <XCircle className="w-3.5 h-3.5 mr-1.5" />
                                Cancel
                              </Button>
                            </div>
                          )}
                        </TableCell>
                      </TableRow>

                      {/* Expanded: ORDER RECEIPT detail cards */}
                      {isExpanded && (
                        <TableRow>
                          <TableCell colSpan={activeTab === "pending" ? 7 : 9} className="p-0 border-b border-slate-200">
                            <div className="bg-slate-50/80 px-6 py-4 space-y-3">
                              {group.rows.map((row) => (
                                <div key={row.id ?? row.splitId} className="bg-white border border-gray-200 rounded-lg p-4">
                                  <div className="flex items-center justify-between mb-3">
                                    <span className="text-sm font-semibold text-gray-800">{row.productName}</span>
                                    <div className="flex items-center gap-2">
                                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-amber-100 text-amber-800">
                                        Ordered: {formatQty(row.quantity)}
                                      </span>
                                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-blue-100 text-blue-800">
                                        Allocated: {formatQty(row.allocatedQty ?? row.qtyToBeDispatched)}
                                      </span>
                                      {activeTab === "history" ? (
                                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-green-100 text-green-800">
                                          Dispatch Qty: {formatQty(row.qtyToBeDispatched)}
                                        </span>
                                      ) : (
                                        row.quantityDelivered > 0 && (
                                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-green-100 text-green-800">
                                            Dispatch Qty: {formatQty(row.quantityDelivered)}
                                          </span>
                                        )
                                      )}
                                      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-purple-100 text-purple-800">
                                        Pending: {formatQty(row.pendingQty != null ? row.pendingQty : Math.max(0, (row.quantity || 0) - (row.quantityDelivered || 0)))}
                                      </span>
                                      {activeTab === "history" && (parseFloat(row.qtyToBeDispatched) > parseFloat(row.allocatedQty) + 0.011) && (
                                        <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-bold bg-red-100 text-red-700">
                                          +{ (parseFloat(row.qtyToBeDispatched) - parseFloat(row.allocatedQty)).toFixed(2) } Extra
                                        </span>
                                      )}
                                      {row.status && (
                                        <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${row.status === 'Order Cancelled' ? 'bg-red-100 text-red-800' : 'bg-green-100 text-green-800'}`}>
                                          {row.status}
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-x-6 gap-y-2 text-xs">
                                    <div>
                                      <span className="text-gray-500">DO Number</span>
                                      <p className="font-mono font-medium text-gray-800">{row.doNumber || row.deliveryOrderNo || "—"}</p>
                                    </div>
                                    {activeTab === "history" && (
                                      <div>
                                        <span className="text-gray-500">Dispatch Qty</span>
                                        <p className="font-medium text-green-700">{formatQty(row.qtyToBeDispatched)}</p>
                                      </div>
                                    )}
                                    {activeTab === "pending" && row.quantityDelivered > 0 && (
                                      <div>
                                        <span className="text-gray-500">Dispatch Qty</span>
                                        <p className="font-medium text-green-700">{formatQty(row.quantityDelivered)}</p>
                                      </div>
                                    )}
                                    {activeTab === "history" && (
                                      <div>
                                        <span className="text-gray-500">Dispatch Date</span>
                                        <p className="font-medium text-gray-800">{row.dateOfDispatch || row.timestamp || "—"}</p>
                                      </div>
                                    )}
                                    <div>
                                      <span className="text-gray-500">Party PO Date</span>
                                      <p className="font-medium text-gray-800">{row.partyPODate || "—"}</p>
                                    </div>
                                    <div>
                                      <span className="text-gray-500">Rate</span>
                                      <p className="font-medium text-gray-800">{row.rate ? `₹${row.rate}` : "—"}</p>
                                    </div>
                                    <div>
                                      <span className="text-gray-500">Total PO Value</span>
                                      <p className="font-medium text-green-700">{row.totalPOValue ? `₹${Number(row.totalPOValue).toLocaleString()}` : "—"}</p>
                                    </div>
                                    {row.freight?.toString().trim().toLowerCase() === "yes" && row.freightAmount > 0 && (
                                      <div>
                                        <span className="text-gray-500">Freight Amount</span>
                                        <p className="font-medium text-green-700">₹{Number(row.freightAmount).toLocaleString()}</p>
                                      </div>
                                    )}
                                    <div>
                                      <span className="text-gray-500">Transporter Type</span>
                                      <p className="font-medium text-gray-800">{row.typeOfTransporting || "—"}</p>
                                    </div>
                                    <div>
                                      <span className="text-gray-500">Payment</span>
                                      <p className="font-medium text-gray-800">{row.paymentToBeTaken || "—"}</p>
                                    </div>
                                    <div>
                                      <span className="text-gray-500">GST Number</span>
                                      <p className="font-medium text-gray-800">{row.gstNumber || "—"}</p>
                                    </div>
                                    <div>
                                      <span className="text-gray-500">Contact Person</span>
                                      <p className="font-medium text-gray-800">{row.contactPersonName || "—"}</p>
                                    </div>
                                    {row.address && (
                                      <div className="col-span-2">
                                        <span className="text-gray-500">Address</span>
                                        <p className="font-medium text-gray-800">{row.address}</p>
                                      </div>
                                    )}
                                    {row.specificConcern && (
                                      <div className="col-span-2">
                                        <span className="text-gray-500">Specific Concern</span>
                                        <p className="font-medium text-orange-700">{row.specificConcern}</p>
                                      </div>
                                    )}
                                  </div>
                                </div>
                              ))}
                            </div>
                          </TableCell>
                        </TableRow>
                      )}


                    </Fragment>
                  )
                })}
              </TableBody>
            </Table>
          </div>
        </div>
      )}

      {/* ── DISPATCH MODAL (Lift-style) ───────────────────────────────────────── */}
      {selectedGroup && (
        <Portal>
          <div
            className="fixed inset-0 z-50 backdrop-blur-md bg-black/40 flex items-center justify-center p-4 duration-200 animate-in fade-in-0"
            onClick={(e) => { if (e.target === e.currentTarget && !submitting) handleCloseModal() }}
          >
          <div className="bg-white rounded-2xl w-full max-w-4xl max-h-[92vh] flex flex-col shadow-2xl duration-200 animate-in fade-in-0 zoom-in-95 slide-in-from-bottom-2 ease-out">

            {/* Modal header */}
            <div className="px-6 py-5 border-b flex items-start justify-between shrink-0">
              <div>
                <h2 className="text-lg font-semibold text-gray-900 flex items-center gap-2">
                  <PackageCheck className="h-5 w-5 text-blue-600" />
                  Dispatch PO
                </h2>
                <div className="flex flex-wrap gap-4 mt-3 text-sm">
                  {[
                    { label: "PO Number", value: selectedGroup.poNumber },
                    { label: "Party", value: selectedGroup.partyName },
                    { label: "Splits", value: `${dispatchLines.length} product${dispatchLines.length > 1 ? "s" : ""}` },
                  ].map((item) => (
                    <div key={item.label} className="px-3 py-2 bg-gray-50 rounded-lg">
                      <p className="text-xs text-gray-500">{item.label}</p>
                      <p className="font-medium text-gray-900">{item.value}</p>
                    </div>
                  ))}
                </div>
              </div>
              <Button variant="ghost" size="sm" onClick={handleClose} disabled={submitting}><X className="h-5 w-5" /></Button>
            </div>

            {/* Scrollable body */}
            <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">

              {/* Products to dispatch table */}
              <div>
                <h3 className="text-sm font-semibold text-gray-700 mb-3 flex items-center gap-2">
                  <span className="w-1 h-4 bg-blue-600 rounded-full" />
                  Products to Dispatch
                </h3>
                {/* Excluded rows badge */}
                {dispatchLines.some((l) => !l.included) && (
                  <div className="flex items-center justify-between px-1 mb-2">
                    <span className="text-xs text-gray-500">
                      <span className="font-medium text-red-600">{dispatchLines.filter((l) => !l.included).length}</span> product{dispatchLines.filter((l) => !l.included).length > 1 ? "s" : ""} excluded from this batch.
                    </span>
                    <button onClick={() => setDispatchLines((p) => p.map((l) => ({ ...l, included: true })))} className="text-xs text-blue-600 hover:underline flex items-center gap-1">
                      <RotateCcw className="w-3 h-3" /> Restore All
                    </button>
                  </div>
                )}

                <div className="border rounded-xl overflow-hidden">
                  <table className="w-full text-sm">
                    <thead className="bg-gray-50 text-xs text-gray-600">
                      <tr>
                        <th className="text-left px-4 py-2.5 font-semibold">DO Number</th>
                        <th className="text-left px-4 py-2.5 font-semibold">Product</th>
                        <th className="text-right px-4 py-2.5 font-semibold">Product Order Qty</th>
                        <th className="text-right px-4 py-2.5 font-semibold">Dispatched Quantity</th>
                        <th className="text-right px-4 py-2.5 font-semibold">Allocated Qty</th>
                        <th className="text-right px-4 py-2.5 font-semibold">Pending</th>
                        <th className="text-right px-4 py-2.5 font-semibold min-w-[120px]">Dispatch *</th>
                        <th className="px-4 py-2.5" />
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {dispatchLines.map((line, idx) => (
                        <tr key={line.splitId} className={`transition-colors ${line.included ? "bg-white" : "bg-gray-50 opacity-60"}`}>
                          <td className="px-4 py-3 font-mono text-xs text-gray-500">{line.doNumber || "—"}</td>
                          <td className="px-4 py-3 font-medium text-gray-800">
                            {!line.included && <span className="inline-block mr-2 text-xs px-1.5 py-0.5 rounded bg-red-100 text-red-600 font-normal">Excluded</span>}
                            {line.productName}
                          </td>
                          <td className="px-4 py-3 text-right text-gray-700">{formatQty(line.quantity)}</td>
                          <td className="px-4 py-3 text-right text-gray-700">{formatQty(line.quantityDelivered)}</td>
                          <td className="px-4 py-3 text-right text-gray-700 font-medium">{formatQty(line.allocatedQty)}</td>
                          <td className="px-4 py-3 text-right font-medium">
                            {(() => {
                              const dispatchQty = parseFloat(line.dispatchQty) || 0
                              const pending = Math.max(0, toNumber(line.pendingQty) - dispatchQty)
                              const dispatchable = getLineDispatchableQty(line)
                              const extra = Math.max(0, dispatchQty - dispatchable)
                              return (
                                <div className="flex flex-col items-end">
                                  <span className={pending > 0 ? "text-amber-600" : "text-green-600"}>{pending.toFixed(2)}</span>
                                  {extra > 0 && (
                                    <span className="text-[10px] text-red-500 font-bold">+{extra.toFixed(2)} Extra</span>
                                  )}
                                </div>
                              )
                            })()}
                          </td>
                          <td className="px-4 py-3 text-right">
                            <Input
                              type="number"
                              step="0.01"
                              min="0"
                              max={getLineDispatchableQty(line)}
                              value={line.dispatchQty}
                              onChange={(e) => updateLineQty(idx, e.target.value)}
                              className="h-8 w-28 text-right ml-auto"
                              disabled={submitting || !line.included}
                            />
                          </td>
                          <td className="px-4 py-3 text-center">
                            {line.included ? (
                              <button
                                onClick={() => toggleLine(idx)}
                                disabled={submitting}
                                title="Exclude from this dispatch batch"
                                className="p-1.5 rounded-lg text-gray-400 hover:text-red-500 hover:bg-red-50 transition-colors disabled:opacity-50"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            ) : (
                              <button
                                onClick={() => toggleLine(idx)}
                                disabled={submitting}
                                title="Restore to this dispatch batch"
                                className="p-1.5 rounded-lg text-gray-400 hover:text-blue-500 hover:bg-blue-50 transition-colors disabled:opacity-50"
                              >
                                <RotateCcw className="w-4 h-4" />
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Common dispatch form */}
              <div>
                <h3 className="text-sm font-semibold text-gray-700 mb-3 flex items-center gap-2">
                  <span className="w-1 h-4 bg-blue-600 rounded-full" />
                  Dispatch Details
                  <span className="text-xs font-normal text-gray-500 ml-1">(applies to all rows above)</span>
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label className="text-sm">Transporter Type <span className="text-red-500">*</span></Label>
                    <Select value={commonForm.typeOfTransporting} onValueChange={(v) => setCommonForm((p) => ({ ...p, typeOfTransporting: v }))} disabled={submitting}>
                      <SelectTrigger className="h-10"><SelectValue placeholder="Select Type" /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="FOR">FOR</SelectItem>
                        <SelectItem value="Ex Factory">Ex Factory</SelectItem>
                        <SelectItem value="Ex Factory But paid by Us">Ex Factory But paid by Us</SelectItem>
                        <SelectItem value="Owned Truck">Owned Truck</SelectItem>
                        <SelectItem value="Direct Supply">Direct Supply</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-2">
                    <Label className="text-sm">Dispatch Date <span className="text-red-500">*</span></Label>
                    <Input type="date" value={commonForm.dateOfDispatch} onChange={(e) => setCommonForm((p) => ({ ...p, dateOfDispatch: e.target.value }))} className="h-10" disabled={submitting} />
                  </div>

                  <div className="space-y-2">
                    <Label className="text-sm">Test Certificate Made</Label>
                    <Select value={commonForm.testCertificateMade} onValueChange={(v) => setCommonForm((p) => ({ ...p, testCertificateMade: v }))} disabled={submitting}>
                      <SelectTrigger className="h-10"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="Yes">Yes</SelectItem>
                        <SelectItem value="No">No</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              </div>

              {/* Summary note */}
              <div className="p-3 bg-blue-50 border border-blue-100 rounded-lg text-xs text-blue-700 flex items-start gap-2">
                <PackageCheck className="w-4 h-4 mt-0.5 shrink-0" />
                <span>
                  Submitting will create <strong>{dispatchLines.filter((l) => l.included).length} DISPATCH record{dispatchLines.filter((l) => l.included).length > 1 ? "s" : ""}</strong> with sequential D-Sr numbers.
                  {dispatchLines.some((l) => !l.included) && (
                    <span className="text-amber-700"> {dispatchLines.filter((l) => !l.included).length} excluded product{dispatchLines.filter((l) => !l.included).length > 1 ? "s" : ""} will remain in Pending for a future dispatch.</span>
                  )}
                </span>
              </div>
            </div>

            {/* Sticky footer */}
            <div className="border-t px-6 py-4 flex justify-end gap-3 shrink-0 bg-white">
              <Button variant="outline" onClick={handleClose} disabled={submitting}>Cancel</Button>
              <Button onClick={handleSubmit} className="bg-blue-600 hover:bg-blue-700 px-6"
                disabled={
                  submitting ||
                  dispatchLines.every((l) => !l.included) ||
                  dispatchLines.some((l) => l.included && (!l.dispatchQty || parseFloat(l.dispatchQty) <= 0)) ||
                  !commonForm.typeOfTransporting ||
                  !commonForm.dateOfDispatch
                }>
                {submitting
                  ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Submitting...</>
                  : <><PackageCheck className="w-4 h-4 mr-2" />Dispatch {dispatchLines.filter((l) => l.included).length} Row{dispatchLines.filter((l) => l.included).length > 1 ? "s" : ""}</>
                }
              </Button>
            </div>
          </div>
        </div>
        </Portal>
      )}

      {/* ── CANCEL ORDER MODAL ───────────────────────────────────────────────── */}
      {cancelGroup && (
        <Portal>
          <div
            className="fixed inset-0 z-50 backdrop-blur-md bg-black/40 flex items-center justify-center p-4 duration-200 animate-in fade-in-0"
            onClick={(e) => { if (e.target === e.currentTarget && !cancelSubmitting) setCancelGroup(null) }}
          >
          <div className="bg-white rounded-2xl w-full max-w-md shadow-2xl duration-200 animate-in fade-in-0 zoom-in-95 slide-in-from-bottom-2 ease-out">
            <div className="px-6 py-5 border-b flex items-start justify-between">
              <div>
                <h2 className="text-lg font-semibold text-gray-900 flex items-center gap-2">
                  <XCircle className="h-5 w-5 text-red-600" />
                  Cancel Order
                </h2>
                <p className="text-sm text-gray-500 mt-1">
                  PO: {cancelGroup.poNumber} — {cancelGroup.partyName}
                </p>
              </div>
              <button onClick={handleCloseCancelModal} disabled={submitting} className="text-gray-400 hover:text-gray-600">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="px-6 py-5 space-y-3">
              <p className="text-sm text-gray-600">
                This will mark all items in this PO as cancelled. Please enter a reason.
              </p>
              <div className="space-y-2">
                <Label className="text-sm">Reason for Cancellation <span className="text-red-500">*</span></Label>
                <textarea
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  disabled={submitting}
                  placeholder="Enter the reason for cancelling this order..."
                  rows={4}
                  className="w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                />
              </div>
            </div>

            <div className="border-t px-6 py-4 flex justify-end gap-3">
              <Button variant="outline" onClick={handleCloseCancelModal} disabled={submitting}>Back</Button>
              <Button
                onClick={handleConfirmCancel}
                variant="destructive"
                disabled={submitting || !cancelReason.trim()}
              >
                {submitting
                  ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Cancelling...</>
                  : <><XCircle className="w-4 h-4 mr-2" />Confirm Cancellation</>
                }
              </Button>
            </div>
          </div>
        </div>
        </Portal>
      )}
    </div>
  )
}
