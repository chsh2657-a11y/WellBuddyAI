'use client';

import type { PrintSettings } from '@wellbuddy/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ImagePlus, X } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { ApiError, apiFetch } from '@/lib/api';
import { can, useSession } from '@/lib/session';

export const PRINT_SETTINGS_KEY = ['settings', 'print'];

/** 인쇄양식(P3-16): 견적서·거래명세서 등에 넣을 로고·직인·입금계좌·안내문과 보일 열 */
export function PrintSettingsForm() {
  const settings = useQuery({
    queryKey: PRINT_SETTINGS_KEY,
    queryFn: () => apiFetch<PrintSettings>('/settings/print'),
  });
  if (!settings.data) return <p className="text-sm text-muted-foreground">불러오는 중…</p>;
  return <Body initial={settings.data} />;
}

function Body({ initial }: { initial: PrintSettings }) {
  const { data: session } = useSession();
  const writable = can(session, 'settings.company', 'write');
  const queryClient = useQueryClient();
  const [form, setForm] = useState<PrintSettings>(initial);
  const set = (patch: Partial<PrintSettings>) => setForm((f) => ({ ...f, ...patch }));
  const save = useMutation({
    mutationFn: () => apiFetch<PrintSettings>('/settings/print', { method: 'PUT', json: form }),
    onSuccess: (saved) => {
      queryClient.setQueryData(PRINT_SETTINGS_KEY, saved);
      toast.success('인쇄양식을 저장했습니다.');
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '저장하지 못했습니다.'),
  });
  const column = (key: keyof PrintSettings['columns'], label: string) => (
    <label className="flex items-center gap-2 text-sm">
      <Switch
        aria-label={`${label} 열`}
        checked={form.columns[key]}
        disabled={!writable}
        onCheckedChange={(v) => set({ columns: { ...form.columns, [key]: v } })}
      />
      {label}
    </label>
  );

  return (
    <div className="grid gap-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">로고·직인</CardTitle>
          <CardDescription>
            견적서·주문서·거래명세서 머리에 로고를, 공급자 상호 옆에 직인을 넣습니다(PNG·JPEG·WEBP).
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-6 sm:grid-cols-2">
          <ImageField
            label="로고"
            fileId={form.logoFileId}
            disabled={!writable}
            onChange={(logoFileId) => set({ logoFileId })}
          />
          <ImageField
            label="직인"
            fileId={form.sealFileId}
            disabled={!writable}
            onChange={(sealFileId) => set({ sealFileId })}
          />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">안내문·항목</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4">
          <FormField id="print-bank" label="입금 계좌" hint="합계 아래에 나옵니다.">
            <Input
              id="print-bank"
              placeholder="예: 국민은행 123-45-6789 예금주 ○○상사"
              value={form.bankInfo}
              disabled={!writable}
              onChange={(e) => set({ bankInfo: e.target.value })}
            />
          </FormField>
          <FormField id="print-quote" label="견적 조건" hint="견적서에만 나옵니다.">
            <Input
              id="print-quote"
              placeholder="예: 견적 유효기간 발행일로부터 30일, 부가세 별도"
              value={form.quoteNote}
              disabled={!writable}
              onChange={(e) => set({ quoteNote: e.target.value })}
            />
          </FormField>
          <FormField id="print-footer" label="하단 안내문">
            <Input
              id="print-footer"
              value={form.footerNote}
              disabled={!writable}
              onChange={(e) => set({ footerNote: e.target.value })}
            />
          </FormField>
          <div className="grid gap-2">
            <p className="text-sm font-medium">품목 표에 보일 열</p>
            <div className="flex flex-wrap gap-6">
              {column('spec', '규격')}
              {column('unitPrice', '단가')}
              {column('vat', '세액')}
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Switch
              aria-label="인수자 서명란"
              checked={form.showReceiverSign}
              disabled={!writable}
              onCheckedChange={(v) => set({ showReceiverSign: v })}
            />
            거래명세서 인수자 서명란
          </label>
          {writable ? (
            <div className="flex justify-end">
              <Button onClick={() => save.mutate()} disabled={save.isPending}>
                {save.isPending ? '저장 중…' : '저장'}
              </Button>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              회사정보 쓰기 권한이 있어야 바꿀 수 있습니다.
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function ImageField({
  label,
  fileId,
  disabled,
  onChange,
}: {
  label: string;
  fileId: string | null;
  disabled: boolean;
  onChange: (id: string | null) => void;
}) {
  const upload = useMutation({
    mutationFn: (file: File) => {
      const body = new FormData();
      body.append('file', file);
      return apiFetch<{ id: string; mimeType: string }>('/files', { method: 'POST', body });
    },
    onSuccess: (f) => {
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(f.mimeType)) {
        toast.error('PNG·JPEG·WEBP 이미지만 쓸 수 있습니다.');
        return;
      }
      onChange(f.id);
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : '올리지 못했습니다.'),
  });
  return (
    <div className="grid gap-2">
      <p className="text-sm font-medium">{label}</p>
      <div className="flex h-24 items-center justify-center rounded-md border bg-white p-2">
        {fileId ? (
          // eslint-disable-next-line @next/next/no-img-element -- 인증 쿠키로 받는 회사 파일
          <img
            src={`/api/files/${fileId}/download`}
            alt={label}
            className="max-h-full max-w-full"
          />
        ) : (
          <span className="text-xs text-muted-foreground">없음</span>
        )}
      </div>
      {!disabled ? (
        <div className="flex gap-2">
          <Button asChild size="sm" variant="outline">
            <label>
              <ImagePlus />
              {fileId ? '바꾸기' : '올리기'}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="sr-only"
                aria-label={`${label} 파일`}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) upload.mutate(file);
                  e.target.value = '';
                }}
              />
            </label>
          </Button>
          {fileId ? (
            <Button size="sm" variant="ghost" onClick={() => onChange(null)}>
              <X />
              지우기
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
