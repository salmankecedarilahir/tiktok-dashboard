"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { signOut, useSession } from "next-auth/react";
import type { Role } from "@prisma/client";
import {
  KeyRound,
  Pencil,
  Plus,
  Search,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  UserMinus,
  Users,
} from "lucide-react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { can, ROLE_BADGE_VARIANT } from "@/lib/permissions";
import { MIN_PASSWORD_LENGTH } from "@/lib/password-policy";
import {
  ALL_USER_ROLES,
  type SerializedManagedUser,
} from "@/lib/user-management";

interface UnlinkedStaffOption {
  id: string;
  name: string;
  type: "INTERNAL" | "EXTERNAL";
  isActive: boolean;
  userId: string | null;
}

type StatusFilter = "all" | "active" | "inactive";

function formatDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat("id-ID", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function UsersManagementClient({
  currentUserId,
}: {
  currentUserId: string;
}) {
  const router = useRouter();
  const { update: updateSession } = useSession();
  const [users, setUsers] = useState<SerializedManagedUser[]>([]);
  const [unlinkedStaff, setUnlinkedStaff] = useState<UnlinkedStaffOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");

  // Create modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [createName, setCreateName] = useState("");
  const [createEmail, setCreateEmail] = useState("");
  const [createRole, setCreateRole] = useState<Role>("VIEWER");
  const [createPassword, setCreatePassword] = useState("");
  const [createMustChange, setCreateMustChange] = useState(true);
  const [createStaffId, setCreateStaffId] = useState<string>("");
  const [createSubmitting, setCreateSubmitting] = useState(false);

  // Edit modal state
  const [editTarget, setEditTarget] = useState<SerializedManagedUser | null>(
    null
  );
  const [editName, setEditName] = useState("");
  const [editRole, setEditRole] = useState<Role>("VIEWER");
  const [editSubmitting, setEditSubmitting] = useState(false);

  // Reset password modal state
  const [resetTarget, setResetTarget] = useState<SerializedManagedUser | null>(
    null
  );
  const [resetPassword, setResetPassword] = useState("");
  const [resetMustChange, setResetMustChange] = useState(true);
  const [resetSubmitting, setResetSubmitting] = useState(false);

  // Toggle active confirmation dialog state
  const [toggleTarget, setToggleTarget] =
    useState<SerializedManagedUser | null>(null);
  const [toggleSubmitting, setToggleSubmitting] = useState(false);

  const fetchUsersAndStaff = useCallback(async () => {
    const [usersRes, staffRes] = await Promise.all([
      fetch("/api/users", { cache: "no-store" }),
      fetch("/api/master/staff", { cache: "no-store" }),
    ]);

    if (!usersRes.ok) {
      const err = await usersRes.json().catch(() => ({}));
      throw new Error(err.error || "Gagal memuat daftar user");
    }

    const usersData = await usersRes.json();
    const nextUsers: SerializedManagedUser[] = Array.isArray(usersData.users)
      ? usersData.users
      : [];

    let nextUnlinkedStaff: UnlinkedStaffOption[] = [];
    if (staffRes.ok) {
      const staffData = await staffRes.json();
      const items: UnlinkedStaffOption[] = Array.isArray(staffData.items)
        ? staffData.items
        : [];
      nextUnlinkedStaff = items.filter((s) => s.userId === null);
    }

    return { nextUsers, nextUnlinkedStaff };
  }, []);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const { nextUsers, nextUnlinkedStaff } = await fetchUsersAndStaff();
      setUsers(nextUsers);
      setUnlinkedStaff(nextUnlinkedStaff);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Gagal memuat data user"
      );
    } finally {
      setLoading(false);
    }
  }, [fetchUsersAndStaff]);

  useEffect(() => {
    let active = true;
    fetchUsersAndStaff()
      .then(({ nextUsers, nextUnlinkedStaff }) => {
        if (!active) return;
        setUsers(nextUsers);
        setUnlinkedStaff(nextUnlinkedStaff);
      })
      .catch((err) => {
        if (!active) return;
        toast.error(
          err instanceof Error ? err.message : "Gagal memuat data user"
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [fetchUsersAndStaff]);

  const activeAdminCount = useMemo(
    () =>
      users.filter((u) => u.isActive && can(u.role, "user:manage")).length,
    [users]
  );

  const stats = useMemo(() => {
    const active = users.filter((u) => u.isActive).length;
    return {
      total: users.length,
      active,
      inactive: users.length - active,
      activeAdmins: activeAdminCount,
    };
  }, [users, activeAdminCount]);

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return users.filter((u) => {
      if (statusFilter === "active" && !u.isActive) return false;
      if (statusFilter === "inactive" && u.isActive) return false;
      if (!q) return true;
      return (
        u.name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.role.toLowerCase().includes(q) ||
        (u.staff?.name.toLowerCase().includes(q) ?? false)
      );
    });
  }, [users, search, statusFilter]);

  function isLastActiveAdmin(user: SerializedManagedUser): boolean {
    return (
      user.isActive &&
      can(user.role, "user:manage") &&
      activeAdminCount <= 1
    );
  }

  function openCreateDialog() {
    setCreateName("");
    setCreateEmail("");
    setCreateRole("VIEWER");
    setCreatePassword("");
    setCreateMustChange(true);
    setCreateStaffId("");
    setCreateOpen(true);
  }

  function openEditDialog(user: SerializedManagedUser) {
    setEditTarget(user);
    setEditName(user.name);
    setEditRole(user.role);
  }

  function openResetDialog(user: SerializedManagedUser) {
    setResetTarget(user);
    setResetPassword("");
    setResetMustChange(true);
  }

  async function handleCreateSubmit(e: React.FormEvent) {
    e.preventDefault();
    setCreateSubmitting(true);
    try {
      const res = await fetch("/api/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: createName,
          email: createEmail,
          role: createRole,
          password: createPassword,
          mustChangePassword: createMustChange,
          staffId: createStaffId || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Gagal membuat user baru");
      }

      toast.success(`Akun "${data.user?.name ?? createName}" berhasil dibuat`);
      setCreateOpen(false);
      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal membuat user");
    } finally {
      setCreateSubmitting(false);
    }
  }

  async function handleEditSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!editTarget || editSubmitting) return;

    const target = editTarget;
    const isSelf = target.id === currentUserId;
    setEditSubmitting(true);
    try {
      const res = await fetch(`/api/users/${target.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: editName,
          role: editRole,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Gagal memperbarui user");
      }

      setEditTarget(null);
      if (isSelf && data.sessionRevoked) {
        toast.success(
          "Role akun Anda diubah. Anda akan dialihkan ke halaman login."
        );
        await signOut({ callbackUrl: "/login" });
        return;
      }

      toast.success(
        data.sessionRevoked
          ? `Perubahan disimpan. Sesi aktif "${target.name}" telah dicabut.`
          : `Profil "${target.name}" berhasil diperbarui.`
      );
      if (isSelf) {
        await updateSession();
        router.refresh();
      }
      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal memperbarui user");
    } finally {
      setEditSubmitting(false);
    }
  }

  async function handleResetSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!resetTarget || resetSubmitting) return;

    const target = resetTarget;
    const isSelf = target.id === currentUserId;
    setResetSubmitting(true);
    try {
      const res = await fetch(`/api/users/${target.id}/reset-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          newPassword: resetPassword,
          mustChangePassword: resetMustChange,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Gagal mereset password");
      }

      setResetTarget(null);
      if (isSelf) {
        toast.success(
          "Password Anda berhasil direset. Silakan login kembali."
        );
        await signOut({ callbackUrl: "/login" });
        return;
      }

      toast.success(
        data.message ||
          `Password "${target.name}" berhasil direset & sesi aktif dicabut.`
      );
      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Gagal mereset password");
    } finally {
      setResetSubmitting(false);
    }
  }

  async function handleToggleActiveConfirm() {
    if (!toggleTarget || toggleSubmitting) return;

    const target = toggleTarget;
    const isSelf = target.id === currentUserId;
    const nextActive = !target.isActive;
    setToggleSubmitting(true);
    try {
      const res = await fetch(`/api/users/${target.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: nextActive }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Gagal mengubah status akun");
      }

      setToggleTarget(null);
      if (isSelf && !nextActive) {
        toast.success("Akun Anda telah dinonaktifkan.");
        await signOut({ callbackUrl: "/login" });
        return;
      }

      toast.success(
        nextActive
          ? `Akun "${target.name}" berhasil diaktifkan kembali.`
          : `Akun "${target.name}" dinonaktifkan dan sesi aktifnya dicabut.`
      );
      await loadData();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Gagal mengubah status akun"
      );
    } finally {
      setToggleSubmitting(false);
    }
  }

  return (
    <div className="p-6 md:p-8 space-y-6 max-w-6xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <Users className="h-6 w-6 text-primary" />
            Manajemen User
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Kelola akun dashboard, role otorisasi, reset password, dan pencabutan
            sesi aktif (berlaku maksimal 1 menit).
          </p>
        </div>
        <Button onClick={openCreateDialog}>
          <Plus className="h-4 w-4 mr-1.5" />
          Tambah User
        </Button>
      </div>

      {/* Ringkasan */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground">
              Total Akun
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{stats.total}</div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground">
              Akun Aktif
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-emerald-600">
              {stats.active}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground">
              ADMIN Aktif
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold flex items-center gap-2">
              {stats.activeAdmins}
              <ShieldCheck className="h-4 w-4 text-primary" />
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground">
              Nonaktif
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold text-muted-foreground">
              {stats.inactive}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Filter & Pencarian */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-col sm:flex-row gap-3 sm:items-center sm:justify-between">
            <div className="relative flex-1 max-w-sm">
              <Search className="h-4 w-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
              <Input
                placeholder="Cari nama, email, atau role..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-9"
              />
            </div>
            <div className="flex items-center gap-1.5">
              {(
                [
                  { id: "all", label: "Semua" },
                  { id: "active", label: "Aktif" },
                  { id: "inactive", label: "Nonaktif" },
                ] as const
              ).map((tab) => (
                <Button
                  key={tab.id}
                  type="button"
                  size="sm"
                  variant={statusFilter === tab.id ? "default" : "outline"}
                  onClick={() => setStatusFilter(tab.id)}
                >
                  {tab.label}
                </Button>
              ))}
            </div>
          </div>
        </CardHeader>

        <CardContent>
          {loading ? (
            <div className="space-y-3">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : filteredUsers.length === 0 ? (
            <div className="text-center py-10 text-sm text-muted-foreground">
              Tidak ada akun yang cocok dengan filter.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Nama & Staf</TableHead>
                    <TableHead>Email</TableHead>
                    <TableHead>Role</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Dibuat</TableHead>
                    <TableHead className="text-right">Aksi</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredUsers.map((u) => {
                    const lastAdmin = isLastActiveAdmin(u);
                    const isSelf = u.id === currentUserId;
                    return (
                      <TableRow
                        key={u.id}
                        className={!u.isActive ? "opacity-65" : undefined}
                      >
                        <TableCell>
                          <div className="font-medium flex items-center gap-1.5">
                            <span>{u.name}</span>
                            {isSelf && (
                              <Badge variant="outline" className="text-[10px]">
                                Anda
                              </Badge>
                            )}
                          </div>
                          {u.staff && (
                            <div className="text-xs text-muted-foreground">
                              Staff: {u.staff.name}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="text-sm">{u.email}</TableCell>
                        <TableCell>
                          <Badge variant={ROLE_BADGE_VARIANT[u.role]}>
                            {u.role}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge
                              variant={u.isActive ? "secondary" : "destructive"}
                            >
                              {u.isActive ? "Aktif" : "Nonaktif"}
                            </Badge>
                            {u.mustChangePassword && (
                              <Badge variant="outline" className="text-[10px]">
                                Wajib ganti password
                              </Badge>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="text-sm text-muted-foreground">
                          {formatDate(u.createdAt)}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => openEditDialog(u)}
                              title="Ubah nama atau role"
                            >
                              <Pencil className="h-3.5 w-3.5 mr-1" />
                              Edit
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => openResetDialog(u)}
                              title="Reset password dan cabut sesi"
                            >
                              <KeyRound className="h-3.5 w-3.5 mr-1" />
                              Reset
                            </Button>
                            <Button
                              size="sm"
                              variant={u.isActive ? "destructive" : "secondary"}
                              disabled={u.isActive && lastAdmin}
                              onClick={() => setToggleTarget(u)}
                              title={
                                u.isActive && lastAdmin
                                  ? "Tidak dapat menonaktifkan ADMIN aktif terakhir"
                                  : u.isActive
                                    ? "Nonaktifkan akun & cabut sesi"
                                    : "Aktifkan kembali akun"
                              }
                            >
                              {u.isActive ? (
                                <>
                                  <UserMinus className="h-3.5 w-3.5 mr-1" />
                                  Nonaktifkan
                                </>
                              ) : (
                                <>
                                  <UserCheck className="h-3.5 w-3.5 mr-1" />
                                  Aktifkan
                                </>
                              )}
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Dialog Tambah User */}
      <Dialog
        open={createOpen}
        onOpenChange={(open) => {
          if (!createSubmitting) setCreateOpen(open);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Tambah User Baru</DialogTitle>
            <DialogDescription>
              Akun baru akan otomatis terhubung 1:1 dengan data Master Staff
              internal.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="create-name">Nama Lengkap</Label>
              <Input
                id="create-name"
                value={createName}
                onChange={(e) => setCreateName(e.target.value)}
                placeholder="contoh: Budi Santoso"
                required
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="create-email">Email</Label>
              <Input
                id="create-email"
                type="email"
                value={createEmail}
                onChange={(e) => setCreateEmail(e.target.value)}
                placeholder="budi@cautools.com"
                required
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="create-role">Role Otorisasi</Label>
              <select
                id="create-role"
                value={createRole}
                onChange={(e) => setCreateRole(e.target.value as Role)}
                className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-xs"
              >
                {ALL_USER_ROLES.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="create-password">
                Password Awal (minimal {MIN_PASSWORD_LENGTH} karakter)
              </Label>
              <Input
                id="create-password"
                type="password"
                value={createPassword}
                onChange={(e) => setCreatePassword(e.target.value)}
                minLength={MIN_PASSWORD_LENGTH}
                required
              />
            </div>

            {unlinkedStaff.length > 0 && (
              <div className="space-y-1.5">
                <Label htmlFor="create-staff">
                  Hubungkan ke Staff Eksisting (Opsional)
                </Label>
                <select
                  id="create-staff"
                  value={createStaffId}
                  onChange={(e) => setCreateStaffId(e.target.value)}
                  className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-xs"
                >
                  <option value="">
                    Otomatis (buat Staff baru atau cocokkan nama)
                  </option>
                  {unlinkedStaff.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.type})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={createMustChange}
                onChange={(e) => setCreateMustChange(e.target.checked)}
                className="rounded border-input"
              />
              <span>Wajib ganti password saat login pertama</span>
            </label>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setCreateOpen(false)}
                disabled={createSubmitting}
              >
                Batal
              </Button>
              <Button type="submit" disabled={createSubmitting}>
                {createSubmitting ? "Menyimpan..." : "Buat Akun"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Dialog Edit User */}
      <Dialog
        open={Boolean(editTarget)}
        onOpenChange={(open) => {
          if (!open && !editSubmitting) setEditTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Edit User</DialogTitle>
            <DialogDescription>
              {editTarget?.email} — mengubah role akan otomatis mencabut sesi
              aktif pengguna ini.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleEditSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="edit-name">Nama</Label>
              <Input
                id="edit-name"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                required
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="edit-role">Role Otorisasi</Label>
              <select
                id="edit-role"
                value={editRole}
                onChange={(e) => setEditRole(e.target.value as Role)}
                disabled={Boolean(editTarget && isLastActiveAdmin(editTarget))}
                className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-xs disabled:opacity-50"
              >
                {ALL_USER_ROLES.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
              {editTarget && isLastActiveAdmin(editTarget) && (
                <p className="text-xs text-amber-600 flex items-center gap-1 mt-1">
                  <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                  Role tidak dapat diturunkan karena ini adalah ADMIN aktif
                  terakhir.
                </p>
              )}
              {editTarget &&
                editTarget.id === currentUserId &&
                editRole !== editTarget.role && (
                  <p className="text-xs text-amber-600 flex items-center gap-1 mt-1">
                    <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                    Mengubah role akun Anda sendiri akan langsung mengeluarkan
                    Anda ke halaman login.
                  </p>
                )}
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setEditTarget(null)}
                disabled={editSubmitting}
              >
                Batal
              </Button>
              <Button type="submit" disabled={editSubmitting}>
                {editSubmitting ? "Menyimpan..." : "Simpan Perubahan"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Dialog Reset Password */}
      <Dialog
        open={Boolean(resetTarget)}
        onOpenChange={(open) => {
          if (!open && !resetSubmitting) setResetTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Reset Password User</DialogTitle>
            <DialogDescription>
              Reset password untuk <strong>{resetTarget?.name}</strong> (
              {resetTarget?.email}). Semua sesi aktif akun ini akan langsung
              dicabut.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleResetSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="reset-password">
                Password Baru (minimal {MIN_PASSWORD_LENGTH} karakter)
              </Label>
              <Input
                id="reset-password"
                type="password"
                value={resetPassword}
                onChange={(e) => setResetPassword(e.target.value)}
                minLength={MIN_PASSWORD_LENGTH}
                required
              />
            </div>

            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={resetMustChange}
                onChange={(e) => setResetMustChange(e.target.checked)}
                className="rounded border-input"
              />
              <span>Wajib ganti password saat login berikutnya</span>
            </label>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setResetTarget(null)}
                disabled={resetSubmitting}
              >
                Batal
              </Button>
              <Button type="submit" disabled={resetSubmitting}>
                {resetSubmitting ? "Mereset..." : "Reset Password"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Konfirmasi Nonaktifkan / Aktifkan */}
      <AlertDialog
        open={Boolean(toggleTarget)}
        onOpenChange={(open) => {
          if (!open && !toggleSubmitting) setToggleTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {toggleTarget?.isActive
                ? `Nonaktifkan akun "${toggleTarget.name}"?`
                : `Aktifkan kembali akun "${toggleTarget?.name}"?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {toggleTarget?.isActive
                ? toggleTarget.id === currentUserId
                  ? "Anda akan menonaktifkan akun Anda sendiri dan langsung dikeluarkan dari dashboard."
                  : "Pengguna tidak akan bisa login dan seluruh sesi aktifnya akan dicabut dalam maksimal 1 menit."
                : "Pengguna akan kembali diizinkan login ke dashboard menggunakan kredensialnya."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={toggleSubmitting}>
              Batal
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                void handleToggleActiveConfirm();
              }}
              disabled={toggleSubmitting}
            >
              {toggleSubmitting
                ? "Memproses..."
                : toggleTarget?.isActive
                  ? "Ya, Nonaktifkan"
                  : "Ya, Aktifkan"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
