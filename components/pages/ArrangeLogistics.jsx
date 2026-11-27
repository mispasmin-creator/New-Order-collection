"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabaseClient";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Loader2,
  Truck,
  CheckCircle,
  Clock,
  Plus,
  Trash2,
  ChevronDown,
  ChevronRight,
  Download,
  Search,
  Building,
  User,
  Filter,
} from "lucide-react";
import { exportToExcel } from "@/lib/exportUtils";
import { groupRowsByPo } from "@/lib/workflowGrouping";
import { Checkbox } from "@/components/ui/checkbox";

const getSplitDisplayRate = (split, allSplits) => {
  if (split.rate) return split.rate;
  const matching = allSplits?.find(
    (s) => s.transporter_name === split.transporter_name && s.rate
  );
  return matching?.rate || null;
};

const getSplitDisplayRateType = (split, allSplits) => {
  if (split.vehicle_details) return split.vehicle_details;
  const matching = allSplits?.find(
    (s) => s.transporter_name === split.transporter_name && s.vehicle_details
  );
  return matching?.vehicle_details || null;
};

// po_logistics_plans.created_at is stored in UTC without a zone suffix,
// while ORDER RECEIPT timestamps are IST wall-clock strings.
const formatDate = (value, { utc = false } = {}) => {
  if (!value) return "—";
  const str = String(value);
  const date = new Date(utc && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(str) ? `${str}Z` : str);
  if (isNaN(date.getTime())) return str;
  const day = String(date.getDate()).padStart(2, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  return `${day}/${month}/${date.getFullYear()}`;
};

export default function ArrangeLogistics({ user }) {
  const [activeTab, setActiveTab] = useState("pending");
  const [pendingOrders, setPendingOrders] = useState([]);
  const [historyOrders, setHistoryOrders] = useState([]);
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedGroup, setSelectedGroup] = useState(null);
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [transporterOptions, setTransporterOptions] = useState([]);
  const [masterTransporters, setMasterTransporters] = useState([]);
  const [expandedPO, setExpandedPO] = useState(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [filterFirm, setFilterFirm] = useState("all");
  const [filterParty, setFilterParty] = useState("all");
  const [selectedProductIds, setSelectedProductIds] = useState(new Set());
  const { toast } = useToast();

  // Get unique options from active orders
  const firmOptions = useMemo(() => {
    const firms = [
      ...new Set(orders.map((order) => order["Firm Name"]).filter(Boolean)),
    ];
    return ["all", ...firms];
  }, [orders]);

  const partyOptions = useMemo(() => {
    const parties = [
      ...new Set(orders.map((order) => order["Party Names"]).filter(Boolean)),
    ];
    return ["all", ...parties];
  }, [orders]);

  const displayOrders = useMemo(() => {
    let filtered = orders;

    if (filterFirm !== "all") {
      filtered = filtered.filter((order) => order["Firm Name"] === filterFirm);
    }

    if (filterParty !== "all") {
      filtered = filtered.filter(
        (order) => order["Party Names"] === filterParty,
      );
    }

    if (searchTerm.trim()) {
      const term = searchTerm.toLowerCase();
      filtered = filtered.filter((order) =>
        Object.values(order).some((v) =>
          v?.toString().toLowerCase().includes(term),
        ),
      );
    }

    return filtered;
  }, [orders, filterFirm, filterParty, searchTerm]);

  const groupedOrders = useMemo(
    () =>
      groupRowsByPo(displayOrders, {
        poNumberKey: "PARTY PO NO (As Per Po Exact)",
        partyNameKey: "Party Names",
      }),
    [displayOrders],
  );

  useEffect(() => {
    fetchOrders();
    fetchMasterTransporters();
  }, []);

  const fetchMasterTransporters = async () => {
    try {
      const { data, error } = await supabase
        .from("MASTER")
        .select('"Transporter Name"')
        .not("Transporter Name", "is", null);
      if (error) throw error;
      if (data) {
        const unique = [
          ...new Set(
            data
              .map((d) => d["Transporter Name"])
              .filter((t) => t && t.trim() !== ""),
          ),
        ];
        setMasterTransporters(unique.sort());
      }
    } catch (error) {
      console.error("Error fetching master transporters:", error);
    }
  };

  const fetchOrders = async () => {
    try {
      setLoading(true);

      let query = supabase
        .from("ORDER RECEIPT")
        .select("*")
        .not("Actual 2", "is", null)
        .not("check_delivery_actual", "is", null);

      if (user?.role !== "ADMIN") {
        const userFirms = user?.firm
          ? user.firm
              .split(",")
              .map((f) => f.trim())
              .filter(Boolean)
          : [];
        if (!userFirms.includes("all") && userFirms.length > 0) {
          query = query.in("Firm Name", userFirms);
        }
      }

      const { data, error } = await query;
      if (error) throw error;

      const orderIds = (data || []).map((row) => row.id);
      let splits = [];
      if (orderIds.length > 0) {
        const { data: splitsData, error: splitsError } = await supabase
          .from("po_logistics_splits")
          .select("po_id, plan_id, transporter_name, vehicle_details, rate")
          .in("po_id", orderIds);
        if (!splitsError && splitsData) {
          splits = splitsData;
        }
      }

      // Arrangement time = creation time of the logistics plan(s) the row's splits belong to
      const planIds = [...new Set(splits.map((s) => s.plan_id).filter(Boolean))];
      const planCreatedAt = {};
      if (planIds.length > 0) {
        const { data: plansData } = await supabase
          .from("po_logistics_plans")
          .select("id, created_at")
          .in("id", planIds);
        (plansData || []).forEach((p) => {
          planCreatedAt[p.id] = p.created_at;
        });
      }

      const mappedOrders = (data || []).map((row) => {
        const rowSplits = splits.filter((s) => s.po_id === row.id);
        const arrangedAt = rowSplits
          .map((s) => planCreatedAt[s.plan_id])
          .filter(Boolean)
          .sort()
          .pop() || null;
        return {
          ...row,
          splits: rowSplits,
          arrangedAt,
        };
      });

      const pending = [];
      const history = [];

      mappedOrders.forEach((row) => {
        const status = row.logistics_status;
        if (!status || status === "Pending Arrangement") {
          pending.push(row);
        } else {
          history.push(row);
        }
      });

      setPendingOrders(pending);
      setHistoryOrders(history);
      setOrders(activeTab === "pending" ? pending : history);
    } catch (error) {
      console.error("Error fetching orders:", error);
      toast({
        title: "Error fetching data",
        description: error.message,
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setOrders(activeTab === "pending" ? pendingOrders : historyOrders);
    setFilterFirm("all");
    setFilterParty("all");
    setSearchTerm("");
  }, [activeTab, pendingOrders, historyOrders]);

  const handleExport = () => {
    const dataToExport = displayOrders.map((order) => ({
      ...order,
      "Type of transporting": order["Type Of Transporting"] || "",
    }));

    exportToExcel(dataToExport, "ArrangeLogistics");
  };

  const emptyOption = () => ({
    transporter_name: "",
    rateType: "",
    cost: "",
  });

  const openArrangeDialog = (group) => {
    setSelectedGroup(group);
    setTransporterOptions([emptyOption(), emptyOption(), emptyOption()]);
    setSelectedProductIds(new Set()); // Start empty so user can select specific products
    setIsDialogOpen(true);
  };

  const toggleProductSelection = (productId) => {
    setSelectedProductIds((prev) => {
      const next = new Set(prev);
      if (next.has(productId)) {
        next.delete(productId);
      } else {
        next.add(productId);
      }
      return next;
    });
  };

  const toggleAllProducts = () => {
    if (selectedProductIds.size === selectedGroup?.rows.length) {
      setSelectedProductIds(new Set());
    } else {
      setSelectedProductIds(new Set(selectedGroup?.rows.map((r) => r.id)));
    }
  };

  const closeDialog = () => {
    setIsDialogOpen(false);
    setSelectedGroup(null);
    setTransporterOptions([]);
  };

  const handleOptionChange = (optionIndex, field, value) => {
    if (field === "cost")
      value = value === "" ? "" : value.replace(/[^0-9.]/g, "");
    setTransporterOptions((prev) => {
      const next = [...prev];
      next[optionIndex] = { ...next[optionIndex], [field]: value };
      return next;
    });
  };

  const addOption = () => {
    if (transporterOptions.length >= 10) {
      toast({
        description: "Max 10 transporter options allowed",
        variant: "destructive",
      });
      return;
    }
    setTransporterOptions((prev) => [...prev, emptyOption()]);
  };

  const removeOption = (optionIndex) => {
    if (transporterOptions.length <= 1) {
      toast({
        description: "At least one transporter option required",
        variant: "destructive",
      });
      return;
    }
    setTransporterOptions((prev) => prev.filter((_, i) => i !== optionIndex));
  };

  const handleSubmit = async () => {
    const validOptions = transporterOptions.filter((o) =>
      o.transporter_name.trim(),
    );
    if (validOptions.length === 0) {
      toast({
        title: "Validation Error",
        description: "Please fill at least one transporter option.",
        variant: "destructive",
      });
      return;
    }

    // For non-Ex-Factory options, Entered Rate is mandatory
    const missingRate = validOptions.some(
      (o) => o.transporter_name !== "Ex Factory Transporter" && !o.cost.trim(),
    );
    if (missingRate) {
      toast({
        title: "Validation Error",
        description:
          "Entered Rate is required for Fixed and Per MT transporter options.",
        variant: "destructive",
      });
      return;
    }

    try {
      setIsSubmitting(true);

      // 1. Create one plan for the entire PO group
      const { data: insertedPlan, error: planError } = await supabase
        .from("po_logistics_plans")
        .insert([
          {
            po_id: selectedGroup.rows[0].id,
            mode: "single",
            status: "Pending Approval",
            created_by:
              user?.name || user?.username || user?.email || "Unknown",
          },
        ])
        .select("id")
        .single();

      if (planError) throw planError;

      const selectedRows = selectedGroup.rows.filter((r) =>
        selectedProductIds.has(r.id),
      );

      // 2. Duplicate splits per product (order) so LogisticsApproval can allocate
      const splitRows = [];
      selectedRows.forEach((order, pIdx) => {
        const remainingToApprove =
          (parseFloat(order.Quantity) || 0) -
          (parseFloat(order.logistics_approved_qty) || 0);
        validOptions.forEach((opt, oIdx) => {
          splitRows.push({
            plan_id: insertedPlan.id,
            po_id: order.id,
            transporter_name: opt.transporter_name,
            vehicle_details: opt.rateType, // Using vehicle_details to store rateType for display
            rate: parseFloat(opt.cost) || 0,
            allocated_qty: oIdx === 0 ? Math.max(0, remainingToApprove) : 0,
            sort_order: pIdx * 10 + oIdx,
          });
        });
      });

      const { error: splitError } = await supabase
        .from("po_logistics_splits")
        .insert(splitRows);

      if (splitError) throw splitError;

      // 3. Update all selected ORDER RECEIPT rows in this PO to Pending Approval
      const { error: updateError } = await supabase
        .from("ORDER RECEIPT")
        .update({
          logistics_status: "Pending Approval",
          approved_logistics_plan_id: null,
        })
        .in(
          "id",
          selectedRows.map((r) => r.id),
        );

      if (updateError) throw updateError;

      toast({
        title: "Success",
        description: "Logistics plan submitted for approval.",
        className: "bg-green-50 text-green-800 border-green-200",
      });

      closeDialog();
      fetchOrders();
    } catch (error) {
      console.error("Error submitting logistics plan:", error);
      toast({
        title: "Submission Error",
        description: error.message,
        variant: "destructive",
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[400px] space-y-4">
        <Loader2 className="w-12 h-12 animate-spin text-blue-600" />
        <span className="text-gray-600">Loading pending logistics...</span>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">
            Arrange Logistics
          </h1>
          <p className="text-gray-600">
            Assign a transporter for each product in a PO
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            onClick={fetchOrders}
            variant="outline"
            className="h-10 px-3"
            disabled={loading}
          >
            <Loader2 className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
          </Button>
          <Button
            onClick={handleExport}
            variant="outline"
            className="h-10 px-3 flex items-center gap-2"
          >
            <Download className="w-4 h-4" />
          </Button>
        </div>
      </div>

      <div className="bg-white border rounded-md shadow-sm p-4 space-y-4">
        <div className="flex flex-col md:flex-row gap-4">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 w-4 h-4" />
            <Input
              placeholder="Search..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="pl-10 h-10"
            />
          </div>

          <Select value={filterFirm} onValueChange={setFilterFirm}>
            <SelectTrigger className="h-10 w-[180px]">
              <Building className="w-4 h-4 mr-2" />
              <SelectValue placeholder="Firm" />
            </SelectTrigger>
            <SelectContent>
              {firmOptions.map((firm) => (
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
              {partyOptions.map((party) => (
                <SelectItem key={party} value={party}>
                  {party === "all" ? "All Parties" : party}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex bg-gray-100 p-1 rounded-md w-fit">
          <button
            onClick={() => setActiveTab("pending")}
            className={`py-1.5 px-4 text-sm font-medium rounded-sm transition-all ${activeTab === "pending" ? "bg-white text-gray-900 shadow-sm" : "text-gray-600 hover:text-gray-900"}`}
          >
            Pending ({pendingOrders.length})
          </button>
          <button
            onClick={() => setActiveTab("history")}
            className={`py-1.5 px-4 text-sm font-medium rounded-sm transition-all ${activeTab === "history" ? "bg-white text-gray-900 shadow-sm" : "text-gray-600 hover:text-gray-900"}`}
          >
            History ({historyOrders.length})
          </button>
        </div>
      </div>

      <Card className="shadow-sm border-gray-200">
        <div className="overflow-auto max-h-[calc(100vh-280px)]">
          <Table>
            <TableHeader>
              <TableRow className="bg-gray-50">
                <TableHead className="w-8" />
                <TableHead>PO Number</TableHead>
                <TableHead>Party Name</TableHead>
                <TableHead>Firm</TableHead>
                <TableHead>Planned</TableHead>
                {activeTab === "history" && <TableHead>Actual</TableHead>}
                <TableHead className="text-right px-6">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {groupedOrders.length === 0 ? (
                <TableRow>
                  <TableCell
                    colSpan={7}
                    className="h-32 text-center text-gray-500"
                  >
                    {searchTerm || filterFirm !== "all" || filterParty !== "all"
                      ? "No matching orders found"
                      : activeTab === "pending"
                        ? "No orders pending arrangement"
                        : "No arrangement history found"}
                  </TableCell>
                </TableRow>
              ) : (
                groupedOrders.map((group) => {
                  const isExpanded = expandedPO === group.key;
                  return (
                    <Fragment key={group.key}>
                      <TableRow
                        className="hover:bg-gray-50/50 cursor-pointer"
                        onClick={() =>
                          setExpandedPO(isExpanded ? null : group.key)
                        }
                      >
                        <TableCell className="text-gray-400">
                          {isExpanded ? (
                            <ChevronDown className="w-4 h-4" />
                          ) : (
                            <ChevronRight className="w-4 h-4" />
                          )}
                        </TableCell>
                        <TableCell className="font-semibold text-gray-900">
                          {group.poNumber}
                        </TableCell>
                        <TableCell className="text-gray-700">
                          {group.partyName}
                        </TableCell>
                        <TableCell className="text-gray-600">
                          {group.rows[0]?.["Firm Name"]}
                        </TableCell>
                        <TableCell className="text-gray-600">
                          {formatDate(group.rows[0]?.check_delivery_actual)}
                        </TableCell>
                        {activeTab === "history" && (
                          <TableCell className="text-gray-600">
                            {formatDate(
                              group.rows.map((r) => r.arrangedAt).filter(Boolean).sort().pop(),
                              { utc: true },
                            )}
                          </TableCell>
                        )}
                        <TableCell className="text-right px-6">
                          {activeTab === "pending" ? (
                            <Button
                              size="sm"
                              className="bg-blue-600 hover:bg-blue-700 shadow-sm"
                              onClick={(e) => {
                                e.stopPropagation();
                                openArrangeDialog(group);
                              }}
                            >
                              <Truck className="w-4 h-4 mr-2" />
                              Arrange
                            </Button>
                          ) : (
                            <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-green-100 text-green-800 border border-green-200 shadow-sm">
                              <CheckCircle className="w-3 h-3 mr-1" />
                              Arranged
                            </span>
                          )}
                        </TableCell>
                      </TableRow>

                      {isExpanded && (
                        <TableRow>
                          <TableCell
                            colSpan={7}
                            className="p-0 border-b border-slate-200"
                          >
                            <div className="bg-slate-50/80 px-6 py-4 space-y-3">
                              {group.rows.map((order) => (
                                <div
                                  key={order.id}
                                  className="bg-white border border-gray-200 rounded-lg p-4"
                                >
                                  <div className="flex items-center justify-between mb-3">
                                    <span className="text-sm font-semibold text-gray-800">
                                      {order["Product Name"]}
                                    </span>
                                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-amber-100 text-amber-800">
                                      <Clock className="w-3 h-3 mr-1" />
                                      Remaining Qty:{" "}
                                      {(
                                        parseFloat(order.Quantity) -
                                        (parseFloat(
                                          order.logistics_approved_qty,
                                        ) || 0)
                                      ).toFixed(2)}
                                    </span>
                                  </div>
                                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-x-6 gap-y-2 text-xs">
                                    <div>
                                      <span className="text-gray-500">
                                        DO Number
                                      </span>
                                      <p className="font-mono font-medium text-gray-800">
                                        {order["DO-Delivery Order No."] || "—"}
                                      </p>
                                    </div>
                                    <div>
                                      <span className="text-gray-500">
                                        Party PO Date
                                      </span>
                                      <p className="font-medium text-gray-800">
                                        {order["Party PO Date"] || "—"}
                                      </p>
                                    </div>
                                    <div>
                                      <span className="text-gray-500">
                                        Rate
                                      </span>
                                      <p className="font-medium text-gray-800">
                                        {order["Rate Of Material"]
                                          ? `₹${order["Rate Of Material"]}`
                                          : "—"}
                                      </p>
                                    </div>
                                    <div>
                                      <span className="text-gray-500">
                                        Basic Value
                                      </span>
                                      <p className="font-medium text-green-700">
                                        {order["Total PO Basic Value"]
                                          ? `₹${Number(order["Total PO Basic Value"]).toLocaleString()}`
                                          : "—"}
                                      </p>
                                    </div>
                                    <div>
                                      <span className="text-gray-500">
                                        PO Amount + GST
                                      </span>
                                      <p className="font-medium text-green-700">
                                        {order["Adjusted Amount"] !== null &&
                                        order["Adjusted Amount"] !== undefined &&
                                        order["Adjusted Amount"] !== ""
                                          ? Number(order["Adjusted Amount"]).toLocaleString()
                                          : "—"}
                                      </p>
                                    </div>
                                    {order["Freight"]?.toString().trim().toLowerCase() === "yes" && Number(order["Freight Amount"]) > 0 && (
                                      <div>
                                        <span className="text-gray-500">Freight Amount</span>
                                        <p className="font-medium text-green-700">₹{Number(order["Freight Amount"]).toLocaleString()}</p>
                                      </div>
                                    )}
                                    <div>
                                      <span className="text-gray-500">
                                        Transporter Type
                                      </span>
                                      <p className="font-medium text-gray-800">
                                        {order["Type Of Transporting"] || "—"}
                                      </p>
                                    </div>
                                    <div>
                                      <span className="text-gray-500">
                                        Payment
                                      </span>
                                      <p className="font-medium text-gray-800">
                                        {order["Payment to Be Taken"] || "—"}
                                      </p>
                                    </div>
                                    <div>
                                      <span className="text-gray-500">
                                        GST Number
                                      </span>
                                      <p className="font-medium text-gray-800">
                                        {order["Gst Number"] || "—"}
                                      </p>
                                    </div>
                                    <div>
                                      <span className="text-gray-500">
                                        Contact Person
                                      </span>
                                      <p className="font-medium text-gray-800">
                                        {order["Contact Person Name"] || "—"}
                                      </p>
                                    </div>
                                    {order["Address"] && (
                                      <div className="col-span-2">
                                        <span className="text-gray-500">
                                          Address
                                        </span>
                                        <p className="font-medium text-gray-800">
                                          {order["Address"]}
                                        </p>
                                      </div>
                                    )}
                                    {order["Specific Concern"] && (
                                      <div className="col-span-2">
                                        <span className="text-gray-500">
                                          Specific Concern
                                        </span>
                                        <p className="font-medium text-orange-700">
                                          {order["Specific Concern"]}
                                        </p>
                                      </div>
                                    )}
                                  </div>

                                  {activeTab === "history" && order.splits && order.splits.length > 0 && (
                                    <div className="mt-4 pt-4 border-t border-gray-100 space-y-3">
                                      <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider">
                                        Submitted Transporter Options
                                      </p>
                                      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                                        {order.splits.map((split, sIdx) => {
                                           const displayRate = getSplitDisplayRate(split, order.splits);
                                           const displayRateType = getSplitDisplayRateType(split, order.splits);
                                           return (
                                             <div key={sIdx} className="bg-slate-50 border border-slate-100 rounded-lg p-3 space-y-1.5 text-xs">
                                               <div className="flex justify-between border-b border-slate-200/60 pb-1 mb-1">
                                                 <span className="text-xs font-semibold text-blue-700">Transporter {sIdx + 1}</span>
                                               </div>
                                               <div>
                                                 <span className="text-gray-400 font-medium text-[9px] uppercase tracking-wider block">Name / Agency</span>
                                                 <span className="font-semibold text-gray-800">{split.transporter_name}</span>
                                               </div>
                                               <div className="grid grid-cols-2 gap-2 pt-1">
                                                 <div>
                                                   <span className="text-gray-400 font-medium text-[9px] uppercase tracking-wider block">Rate Type</span>
                                                   <span className="font-medium text-gray-700">{displayRateType || "—"}</span>
                                                 </div>
                                                 <div>
                                                   <span className="text-gray-400 font-medium text-[9px] uppercase tracking-wider block">Entered Rate</span>
                                                   <span className="font-bold text-green-700">
                                                     {displayRate ? `₹${Number(displayRate).toLocaleString("en-IN")}` : "—"}
                                                   </span>
                                                 </div>
                                               </div>
                                             </div>
                                           );
                                         })}
                                      </div>
                                    </div>
                                  )}
                                </div>
                              ))}
                            </div>
                          </TableCell>
                        </TableRow>
                      )}
                    </Fragment>
                  );
                })
              )}
            </TableBody>
          </Table>
        </div>
      </Card>

      <Dialog
        open={isDialogOpen}
        onOpenChange={(open) => !open && closeDialog()}
      >
        <DialogContent className="sm:max-w-5xl max-h-[94vh] overflow-y-auto p-0">
          <DialogHeader className="p-6 pb-4 border-b">
            <DialogTitle className="text-xl font-semibold flex items-center gap-2">
              <Truck className="h-5 w-5 text-blue-600" />
              Arrange Logistics
            </DialogTitle>
            <div className="flex flex-col gap-2 mt-4 text-sm">
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs font-semibold text-gray-500 uppercase tracking-wider">
                  Select Products for this Plan
                </span>
                <button
                  onClick={toggleAllProducts}
                  className="text-[10px] font-bold text-blue-600 hover:text-blue-700 uppercase"
                >
                  {selectedProductIds.size === selectedGroup?.rows.length
                    ? "Unselect All"
                    : "Select All"}
                </button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                {selectedGroup?.rows.map((row) => (
                  <div
                    key={row.id}
                    className={`p-3 rounded-lg border transition-all flex items-center cursor-pointer ${
                      selectedProductIds.has(row.id)
                        ? "bg-blue-50 border-blue-200 shadow-sm"
                        : "bg-gray-50 border-gray-100 opacity-60"
                    }`}
                    onClick={() => toggleProductSelection(row.id)}
                  >
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="flex items-center"
                    >
                      <Checkbox
                        checked={selectedProductIds.has(row.id)}
                        onCheckedChange={() => toggleProductSelection(row.id)}
                        className="mr-3"
                      />
                    </div>
                    <div className="flex flex-col min-w-0">
                      <span
                        className="font-medium text-gray-800 truncate text-xs"
                        title={row["Product Name"]}
                      >
                        {row["Product Name"]}
                      </span>
                      <span className="text-[10px] font-bold text-gray-500">
                        {Math.max(
                          0,
                          (parseFloat(row.Quantity) || 0) -
                            (parseFloat(row.logistics_approved_qty) || 0),
                        )}{" "}
                        {row["Type Of Measurement"] || "Tons"}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </DialogHeader>

          <div className="p-6 space-y-4">
            <div className="border-t bg-gray-50 py-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-gray-700">
                  Transporter Type
                </span>
                <span className="font-medium text-gray-800">
                  {selectedGroup?.rows[0]?.["Type Of Transporting"] || "—"}
                </span>
              </div>
            </div>
            <div className="flex items-center justify-between mb-4">
              <div>
                <p className="text-sm font-medium text-gray-700">
                  Transporter Options
                </p>
                <p className="text-xs text-gray-500">
                  Provide options for the entire PO (max 10).
                </p>
              </div>
              <Button variant="outline" size="sm" onClick={addOption}>
                <Plus className="w-4 h-4 mr-1" /> Add Transporter
              </Button>
            </div>

            <div className="grid gap-4 lg:grid-cols-3">
              {transporterOptions.map((opt, oIdx) => {
                const totalRemainingQty =
                  selectedGroup?.rows.reduce((sum, r) => {
                    const rem =
                      (parseFloat(r.Quantity) || 0) -
                      (parseFloat(r.logistics_approved_qty) || 0);
                    return sum + Math.max(0, rem);
                  }, 0) || 1;
                const entered = parseFloat(opt.cost) || 0;
                const isFixed = opt.rateType === "Fixed";
                const estTotalCost = isFixed
                  ? entered
                  : entered * totalRemainingQty;
                const estRatePerMt = isFixed
                  ? entered / totalRemainingQty
                  : entered;
                const isExFactory =
                  opt.transporter_name === "Ex Factory Transporter";

                return (
                  <div
                    key={oIdx}
                    className={`border rounded-xl p-4 space-y-4 transition-all ${
                      isExFactory
                        ? "border-amber-300 bg-amber-50/30 hover:border-amber-400"
                        : "border-gray-200 bg-gray-50/30 hover:border-gray-300"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-gray-500 uppercase tracking-wider">
                        Transporter {oIdx + 1}
                      </span>
                      {transporterOptions.length > 1 && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => removeOption(oIdx)}
                          className="h-7 w-7 p-0 text-red-400 hover:text-red-500 hover:bg-red-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </Button>
                      )}
                    </div>

                    <div className="space-y-1">
                      <Label className="text-[10px] font-medium text-gray-400 uppercase tracking-wider">
                        Name / Agency
                      </Label>
                      <Select
                        value={opt.transporter_name}
                        onValueChange={(v) =>
                          handleOptionChange(oIdx, "transporter_name", v)
                        }
                      >
                        <SelectTrigger className="h-9 bg-white text-sm">
                          <SelectValue placeholder="Select Transporter" />
                        </SelectTrigger>
                        <SelectContent
                          position="popper"
                          side="bottom"
                          sideOffset={4}
                          className="max-h-60 overflow-y-auto"
                        >
                          {masterTransporters.length === 0 ? (
                            <SelectItem value="loading" disabled>
                              Loading...
                            </SelectItem>
                          ) : (
                            masterTransporters.map((name) => (
                              <SelectItem key={name} value={name}>
                                {name}
                              </SelectItem>
                            ))
                          )}
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <Label className="block mb-1 text-[10px] font-medium text-gray-400 uppercase tracking-wider">
                          Rate Type
                        </Label>
                        <Select
                          value={opt.rateType || undefined}
                          onValueChange={(value) =>
                            handleOptionChange(oIdx, "rateType", value)
                          }
                          disabled={isExFactory}
                        >
                          <SelectTrigger className="text-sm border-gray-200 h-9 bg-white text-gray-700">
                            <SelectValue placeholder="Type" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="Fixed">Fixed</SelectItem>
                            <SelectItem value="Per MT">Per MT</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div>
                        <Label className="block mb-1 text-[10px] font-medium text-gray-400 uppercase tracking-wider">
                          Entered Rate
                          {!isExFactory && (
                            <span className="text-red-500 ml-0.5">*</span>
                          )}
                          {isExFactory && (
                            <span className="text-amber-500 ml-1 normal-case text-[9px]">
                              (Optional)
                            </span>
                          )}
                        </Label>
                        <Input
                          value={opt.cost}
                          onChange={(e) =>
                            handleOptionChange(oIdx, "cost", e.target.value)
                          }
                          className={`text-sm border-gray-200 h-9 bg-white ${
                            !isExFactory && !opt.cost
                              ? "border-red-200 focus-visible:ring-red-400"
                              : ""
                          }`}
                          placeholder={isExFactory ? "Optional" : "0.00"}
                        />
                      </div>
                    </div>

                    {opt.cost && opt.rateType && (
                      <div className="pt-3 border-t border-gray-100 space-y-2">
                        <div className="flex justify-between items-center p-2 rounded-lg bg-blue-50/50 border border-blue-100/50">
                          <span className="text-xs font-medium text-blue-700">
                            Est. Rate per MT:
                          </span>
                          {(() => {
                            const totalSelectedRemainingQty =
                              selectedGroup?.rows
                                .filter((r) => selectedProductIds.has(r.id))
                                .reduce((sum, r) => {
                                  const rem =
                                    (parseFloat(r.Quantity) || 0) -
                                    (parseFloat(r.logistics_approved_qty) || 0);
                                  return sum + Math.max(0, rem);
                                }, 0) || 1;
                            const enteredVal = parseFloat(opt.cost) || 0;
                            const isFixedVal = opt.rateType === "Fixed";
                            const ratePerMt = isFixedVal
                              ? enteredVal / totalSelectedRemainingQty
                              : enteredVal;
                            return (
                              <span className="text-sm font-bold text-blue-700">
                                ₹
                                {ratePerMt.toLocaleString("en-IN", {
                                  maximumFractionDigits: 2,
                                })}
                              </span>
                            );
                          })()}
                        </div>
                        <div className="flex justify-between items-center px-2 text-xs">
                          <span className="text-gray-500 italic">
                            Selected Items Est. Cost:
                          </span>
                          {(() => {
                            const totalSelectedRemainingQty =
                              selectedGroup?.rows
                                .filter((r) => selectedProductIds.has(r.id))
                                .reduce((sum, r) => {
                                  const rem =
                                    (parseFloat(r.Quantity) || 0) -
                                    (parseFloat(r.logistics_approved_qty) || 0);
                                  return sum + Math.max(0, rem);
                                }, 0) || 1;
                            const enteredVal = parseFloat(opt.cost) || 0;
                            const isFixedVal = opt.rateType === "Fixed";
                            const totalCost = isFixedVal
                              ? enteredVal
                              : enteredVal * totalSelectedRemainingQty;
                            return (
                              <span className="font-semibold text-gray-700">
                                ₹
                                {totalCost.toLocaleString("en-IN", {
                                  maximumFractionDigits: 2,
                                })}
                              </span>
                            );
                          })()}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="sticky bottom-0 bg-white border-t p-4 px-6 flex justify-end gap-3 shadow-[0_-4px_6px_-1px_rgba(0,0,0,0.05)]">
            <Button
              variant="outline"
              onClick={closeDialog}
              disabled={isSubmitting}
              className="px-6"
            >
              Cancel
            </Button>
            <Button
              onClick={handleSubmit}
              disabled={
                isSubmitting ||
                selectedProductIds.size === 0 ||
                transporterOptions.every((o) => !o.transporter_name.trim())
              }
              className="px-6 bg-green-600 hover:bg-green-700"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />{" "}
                  Submitting...
                </>
              ) : (
                <>
                  <CheckCircle className="w-4 h-4 mr-2" /> Submit for Approval
                </>
              )}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
