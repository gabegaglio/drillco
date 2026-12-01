import { useState } from 'react';
import type { Ctx } from '../engine/types';
import { pcNic } from '../engine/device';
import { V, maskContiguous, ifaceMac } from '../engine/net';
import { dhcpRequest } from '../engine/topology';

export type PcView = 'cmd' | 'ip';

/** Packet Tracer-style Desktop app switcher shown above a PC's console. */
export function PcTabs({ value, onChange }: { value: PcView; onChange: (v: PcView) => void }) {
  return (
    <div className="pc-tabs" role="tablist" aria-label="PC desktop">
      {(
        [
          ['cmd', 'Command Prompt'],
          ['ip', 'IP Configuration'],
        ] as const
      ).map(([v, label]) => (
        <button key={v} role="tab" aria-selected={value === v} className={value === v ? 'on' : ''} onClick={() => onChange(v)}>
          {label}
        </button>
      ))}
    </div>
  );
}

interface Props {
  ctx: Ctx;
  onChange: () => void;
}

/** "0003.e452.ed57" → "00-03-E4-52-ED-57" (how Windows prints a MAC) */
const winMac = (mac: string) =>
  mac
    .replace(/\./g, '')
    .toUpperCase()
    .match(/../g)!
    .join('-');

const validIp = (s: string) => V.ip(s.trim());
const validMask = (s: string) => validIp(s) && maskContiguous(s.trim()) && s.trim() !== '0.0.0.0';

/**
 * PC "Desktop → IP Configuration", styled after the Windows 11 Settings → Network & internet →
 * Ethernet page. Writes the same device state as the PC's `ip address` / `gateway` /
 * `ipconfig /renew` commands, so lab grading doesn't care which one you used.
 */
export default function PcSettings({ ctx, onChange }: Props) {
  const { dev } = ctx;
  const nic = pcNic(dev);
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState('');

  const cabled = ctx.links.some((l) => (l.a[0] === dev.id && l.a[1] === nic.name) || (l.b[0] === dev.id && l.b[1] === nic.name));
  const status = !cabled ? 'Not connected' : nic.ip ? 'Connected' : 'No network access';
  const mac = winMac(ifaceMac(dev.id, nic.name));

  function save(f: Form) {
    if (f.auto) {
      nic.dhcp = true;
      nic.shutdown = false;
      const lease = dhcpRequest({ devices: ctx.devices, links: ctx.links }, dev, nic);
      if (lease) {
        nic.ip = { addr: lease.ip, mask: lease.mask };
        dev.defaultGateway = lease.gw;
        if (lease.dns) dev.dns.nameServer = lease.dns;
        setNotice('');
      } else {
        nic.ip = undefined;
        dev.defaultGateway = undefined;
        setNotice('DHCP request failed — no DHCP server answered. Check the pool, the relay (ip helper-address) and the VLAN.');
      }
    } else {
      nic.dhcp = false;
      nic.shutdown = false;
      nic.ip = { addr: f.ip.trim(), mask: f.mask.trim() };
      dev.defaultGateway = f.gw.trim() || undefined;
      dev.dns.nameServer = f.dns.trim() || undefined;
      setNotice('');
    }
    setEditing(false);
    onChange();
  }

  const rows: [string, string][] = [
    ['IP assignment', nic.dhcp ? 'Automatic (DHCP)' : nic.ip ? 'Manual' : 'Not configured'],
    ['IPv4 address', nic.ip?.addr ?? '—'],
    ['IPv4 subnet mask', nic.ip?.mask ?? '—'],
    ['IPv4 default gateway', dev.defaultGateway ?? '—'],
    ['IPv4 DNS servers', dev.dns.nameServer ?? '—'],
    ['Description', nic.name],
    ['Physical address (MAC)', mac],
  ];

  return (
    <div className="win11">
      <div className="win-crumb">
        <span className="win-crumb-dim">Network &amp; internet</span>
        <span className="win-crumb-sep">›</span>
        <span>Ethernet</span>
      </div>

      <div className="win-card win-hero">
        <svg className="win-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 5h16v10H4z M9 15v3 M15 15v3 M6 18h12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
        </svg>
        <div>
          <div className="win-title">{dev.name}</div>
          <div className="win-sub">{status}</div>
        </div>
      </div>

      {notice && <div className="win-card win-notice">{notice}</div>}

      <div className="win-card win-row">
        <div>
          <div className="win-label">IP assignment</div>
          <div className="win-sub">{nic.dhcp ? 'Automatic (DHCP)' : 'Manual'}</div>
        </div>
        <button className="win-btn" onClick={() => setEditing(true)}>
          Edit
        </button>
      </div>

      <div className="win-card win-props">
        {rows.slice(1).map(([k, v]) => (
          <div key={k} className="win-prop">
            <span className="win-prop-k">{k}:</span>
            <span className="win-prop-v">{v}</span>
          </div>
        ))}
        <button className="win-btn win-copy" onClick={() => navigator.clipboard?.writeText(rows.map(([k, v]) => `${k}: ${v}`).join('\n'))}>
          Copy
        </button>
      </div>

      {editing && (
        <EditDialog
          initial={{
            auto: !!nic.dhcp,
            ip: nic.ip?.addr ?? '',
            mask: nic.ip?.mask ?? '',
            gw: dev.defaultGateway ?? '',
            dns: dev.dns.nameServer ?? '',
          }}
          onSave={save}
          onCancel={() => setEditing(false)}
        />
      )}
    </div>
  );
}

interface Form {
  auto: boolean;
  ip: string;
  mask: string;
  gw: string;
  dns: string;
}

function EditDialog({ initial, onSave, onCancel }: { initial: Form; onSave: (f: Form) => void; onCancel: () => void }) {
  const [f, setF] = useState<Form>(initial);
  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  const err = {
    ip: !f.auto && !validIp(f.ip),
    mask: !f.auto && !validMask(f.mask),
    gw: !f.auto && f.gw.trim() !== '' && !validIp(f.gw),
    dns: !f.auto && f.dns.trim() !== '' && !validIp(f.dns),
  };
  const ok = f.auto || !Object.values(err).some(Boolean);
  const field = (k: 'ip' | 'mask' | 'gw' | 'dns', label: string, placeholder: string) => (
    <label className="win-field">
      <span>{label}</span>
      <input
        className={`win-input ${err[k] && f[k] !== '' ? 'bad' : ''}`}
        value={f[k]}
        onChange={set(k)}
        placeholder={placeholder}
        spellCheck={false}
        autoComplete="off"
        inputMode="decimal"
      />
    </label>
  );

  return (
    <div className="win-scrim" onClick={onCancel}>
      <form
        className="win-dialog"
        role="dialog"
        aria-label="Edit IP settings"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) onSave(f);
        }}
        onKeyDown={(e) => e.key === 'Escape' && onCancel()}
      >
        <div className="win-dialog-body">
          <h3>Edit IP settings</h3>
          <select className="win-select" value={f.auto ? 'auto' : 'manual'} onChange={(e) => setF({ ...f, auto: e.target.value === 'auto' })}>
            <option value="auto">Automatic (DHCP)</option>
            <option value="manual">Manual</option>
          </select>
          {!f.auto && (
            <>
              <div className="win-section">IPv4</div>
              {field('ip', 'IP address', 'e.g. 192.168.1.10')}
              {field('mask', 'Subnet mask', 'e.g. 255.255.255.0')}
              {field('gw', 'Gateway', 'optional')}
              {field('dns', 'Preferred DNS', 'optional')}
            </>
          )}
        </div>
        <div className="win-dialog-foot">
          <button type="submit" className="win-btn win-accent" disabled={!ok}>
            Save
          </button>
          <button type="button" className="win-btn" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}
