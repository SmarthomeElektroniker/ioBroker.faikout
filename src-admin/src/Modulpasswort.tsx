/*
 * Passwoerter geschuetzter Module: Wo ein Modul ein Passwort verlangt, steht hier gleich das Feld dafuer.
 *
 * Angaben unter `custom` im Schema:
 *   quelle  Formularwert mit den geschuetzten Modulen: `_found` (Tabelle der Suche, Zeilen mit `schutz`) oder
 *           ein JSON-Text {ip, name, schutz, webOk} (`_bindSchutz`, `_modSchutz`)
 *   liste   true: darunter die hinterlegten Passwoerter mit "Entfernen"
 *
 * "Passwort pruefen" schickt das eingetippte Passwort an den Adapter (modulPasswortPruefen), der es an genau dieser
 * Adresse ausprobiert. Stimmt es, traegt die Seite es in `modulPasswoerter` ein - EIN Text (JSON), den Admin und
 * js-controller verschluesselt speichern (encryptedNative). Der Adapter schickt nie ein Passwort zurueck.
 */
import React, { useState } from 'react';
import { Box, Button, TextField } from '@mui/material';
import { I18n } from '@iobroker/gui-components';
import { ConfigGeneric, type ConfigGenericProps, type ConfigGenericState } from '@iobroker/json-config';

import { t as text, type Schluessel } from './Modulpasswort.texte';

export interface Eintrag {
    id: string;
    name: string;
    web: string;
    einst: string;
}
export interface Geschuetzt {
    ip: string;
    name: string;
    schutz: 'web' | 'einst';
    /** Web-Passwort stimmt schon, es fehlt nur das der Einstellungen */
    webOk?: boolean;
}
export interface Eingabe {
    pass: string;
    einst: string;
}
interface Antwort {
    ok?: boolean;
    text?: string;
    schutz?: 'web' | 'einst';
    webOk?: boolean;
    id?: string;
    name?: string;
    felder?: string[];
    zeilen?: unknown[];
}
export interface Ergebnis {
    ok: boolean;
    text: string;
    /** Name des Moduls, erst nach der Anmeldung bekannt */
    name?: string;
    /** das Modul verlangt fuer die Einstellungen ein zweites Passwort */
    zweites?: boolean;
}

/** `modulPasswoerter` lesen; Unbrauchbares zaehlt als leer (wie lib/modulzugang.js). */
export function listeLesen(wert: unknown): Eintrag[] {
    try {
        const roh: unknown = JSON.parse(typeof wert === 'string' && wert ? wert : '[]');
        return (Array.isArray(roh) ? roh : [])
            .filter((e: any) => e && typeof e.id === 'string')
            .map((e: any) => ({ id: e.id, name: String(e.name || ''), web: String(e.web || ''), einst: String(e.einst || '') }));
    } catch {
        return [];
    }
}

/** Gepruefte Eingabe eintragen: nur die Passwoerter, die das Modul verlangt hat. */
export function eintragen(liste: Eintrag[], antwort: { id: string; name: string; felder: string[] }, eingabe: Eingabe): Eintrag[] {
    const alt = liste.find(e => e.id === antwort.id);
    const web = antwort.felder.includes('web') ? eingabe.pass || alt?.web || '' : '';
    const einst = antwort.felder.includes('einst') ? eingabe.einst || eingabe.pass : '';
    return [...liste.filter(e => e.id !== antwort.id), { id: antwort.id, name: antwort.name, web, einst }];
}

/** Geschuetzte Module aus dem Formularwert (Tabelle oder JSON-Text). */
export function geschuetzte(wert: unknown): Geschuetzt[] {
    let roh: unknown = wert;
    if (typeof wert === 'string') {
        try {
            roh = [JSON.parse(wert)];
        } catch {
            roh = [];
        }
    }
    return (Array.isArray(roh) ? roh : []).filter((z: any) => z && z.ip && (z.schutz === 'web' || z.schutz === 'einst'));
}

const FELD_STIL = { flex: '1 1 240px', maxWidth: 420, minWidth: 0 };

function PasswortFeld(props: { label: string; wert: string; aus: boolean; onWert: (v: string) => void; onEnter: () => void }): React.JSX.Element {
    return (
        <TextField
            variant="standard"
            type="password"
            label={props.label}
            value={props.wert}
            disabled={props.aus}
            onChange={e => props.onWert(e.target.value)}
            onKeyDown={e => {
                if (e.key === 'Enter' && props.wert) {
                    e.preventDefault();
                    props.onEnter();
                }
            }}
            slotProps={{ htmlInput: { autoComplete: 'new-password', spellCheck: false } }}
            sx={FELD_STIL}
        />
    );
}

export interface AnsichtProps {
    module: Geschuetzt[];
    gespeichert: Eintrag[];
    /** Ergebnis je Adresse */
    ergebnisse: Record<string, Ergebnis>;
    /** Adressen, die gerade geprueft werden */
    laeuft: string[];
    mitListe: boolean;
    sprache: string;
    dunkel: boolean;
    onPruefen: (ips: string[], eingabe: Eingabe) => void;
    onEntfernen: (id: string) => void;
}

export function ModulpasswortAnsicht(props: AnsichtProps): React.JSX.Element | null {
    const { module, ergebnisse, laeuft, dunkel } = props;
    const [eingaben, setEingaben] = useState<Record<string, Eingabe>>({});
    const [alle, setAlle] = useState('');
    const t = (s: Schluessel, ...w: (string | number)[]): string => text(props.sprache, s, ...w);
    const gut = dunkel ? '#5cc46f' : '#2e7d3e';
    const warn = dunkel ? '#f0b04a' : '#a86a00';
    const liste = props.mitListe ? props.gespeichert : [];
    // Erfolge bleiben sichtbar, auch wenn das Modul danach nicht mehr als geschuetzt gemeldet wird
    const erledigt = Object.entries(ergebnisse).filter(([ip, e]) => e.ok && !module.some(m => m.ip === ip));
    if (!module.length && !liste.length && !erledigt.length) {
        return null;
    }
    const meldung = (e: Ergebnis): React.JSX.Element => (
        <Box
            role="status"
            sx={{ color: e.ok ? gut : warn, fontWeight: 500, overflowWrap: 'anywhere' }}
        >
            {`${e.ok ? '✓' : '⚠'} ${e.name ? `${e.name}: ` : ''}${e.text}${e.ok && !props.mitListe ? ` ${t('nochmal')}` : ''}`}
        </Box>
    );
    return (
        <Box
            className="fk-modulpasswort"
            sx={{
                width: '100%',
                boxSizing: 'border-box',
                color: 'text.primary',
                border: '1px solid',
                borderColor: module.length ? warn : 'divider',
                borderRadius: '10px',
                padding: '12px 14px',
                display: 'flex',
                flexDirection: 'column',
                gap: '12px',
            }}
        >
            {module.length ? <Box sx={{ fontWeight: 600 }}>{`🔒 ${t('titel')}`}</Box> : null}
            {module.length > 1 ? (
                <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'flex-end' }}>
                    <PasswortFeld
                        label={t('alle', module.length)}
                        wert={alle}
                        aus={laeuft.length > 0}
                        onWert={setAlle}
                        onEnter={() => props.onPruefen(module.map(m => m.ip), { pass: alle, einst: '' })}
                    />
                    <Button
                        variant="outlined"
                        disabled={!alle || laeuft.length > 0}
                        onClick={() => props.onPruefen(module.map(m => m.ip), { pass: alle, einst: '' })}
                    >
                        {t('allePruefen')}
                    </Button>
                </Box>
            ) : null}
            {module.map(m => {
                const e = eingaben[m.ip] || { pass: '', einst: '' };
                const erg = ergebnisse[m.ip];
                const nurEinst = m.schutz === 'einst' && !!m.webOk;
                const zweites = nurEinst || !!erg?.zweites;
                const setzen = (neu: Partial<Eingabe>): void => setEingaben({ ...eingaben, [m.ip]: { ...e, ...neu } });
                const beschaeftigt = laeuft.includes(m.ip);
                const pruefen = (): void => props.onPruefen([m.ip], e);
                return (
                    <Box
                        key={m.ip}
                        data-modul={m.ip}
                        sx={{ borderTop: '1px solid', borderColor: 'divider', paddingTop: '10px', display: 'flex', flexDirection: 'column', gap: '8px' }}
                    >
                        <Box sx={{ overflowWrap: 'anywhere' }}>
                            <b>{m.name || t('ohneNamen')}</b>
                            {` (${m.ip})`}
                        </Box>
                        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'flex-end' }}>
                            {nurEinst ? null : (
                                <PasswortFeld
                                    label={t('passwort')}
                                    wert={e.pass}
                                    aus={beschaeftigt}
                                    onWert={v => setzen({ pass: v })}
                                    onEnter={pruefen}
                                />
                            )}
                            {zweites ? (
                                <PasswortFeld
                                    label={t('passwortEinst')}
                                    wert={e.einst}
                                    aus={beschaeftigt}
                                    onWert={v => setzen({ einst: v })}
                                    onEnter={pruefen}
                                />
                            ) : null}
                            <Button
                                variant="contained"
                                disabled={beschaeftigt || !(nurEinst ? e.einst : e.pass)}
                                onClick={pruefen}
                            >
                                {beschaeftigt ? t('laeuft') : t('pruefen')}
                            </Button>
                        </Box>
                        {erg && !beschaeftigt ? meldung(erg) : null}
                    </Box>
                );
            })}
            {erledigt.map(([ip, e]) => (
                <React.Fragment key={ip}>{meldung(e)}</React.Fragment>
            ))}
            {liste.length ? (
                <Box sx={{ borderTop: module.length || erledigt.length ? '1px solid' : 'none', borderColor: 'divider', paddingTop: module.length || erledigt.length ? '10px' : 0 }}>
                    <Box sx={{ fontWeight: 600, marginBottom: '4px' }}>{t('gespeichert')}</Box>
                    {liste.map(e => (
                        <Box
                            key={e.id}
                            sx={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}
                        >
                            <Box sx={{ flex: '0 1 auto', overflowWrap: 'anywhere' }}>{e.name || e.id}</Box>
                            <Button
                                size="small"
                                title={t('entfernenTipp', e.name || e.id)}
                                aria-label={t('entfernenTipp', e.name || e.id)}
                                onClick={() => props.onEntfernen(e.id)}
                            >
                                {t('entfernen')}
                            </Button>
                        </Box>
                    ))}
                </Box>
            ) : null}
            <Box sx={{ fontSize: '0.8125rem', color: 'text.secondary' }}>{t('http')}</Box>
        </Box>
    );
}

interface Zustand extends ConfigGenericState {
    ergebnisse: Record<string, Ergebnis>;
    laeuft: string[];
}

class Modulpasswort extends ConfigGeneric<ConfigGenericProps, Zustand> {
    angaben(): { quelle: string; liste: boolean } {
        const roh = (this.props.schema || {}) as unknown as { custom?: { quelle?: string; liste?: boolean } };
        return { quelle: roh.custom?.quelle || '_found', liste: roh.custom?.liste === true };
    }

    daten(): Record<string, unknown> {
        return (this.props.data || {}) as Record<string, unknown>;
    }

    /**
     * Mehrere Formularwerte in EINEM Schritt setzen. Fertig, wenn sie in `props.data` angekommen sind - sonst
     * ginge die naechste Aenderung (weitere Module) vom alten Stand aus und naehme diese wieder zurueck.
     */
    setzen(werte: Record<string, unknown>): Promise<void> {
        const onChange = this.props.onChange as unknown as (daten: unknown, wert: undefined, cb: () => void) => void;
        return new Promise(fertig => onChange({ ...this.daten(), ...werte }, undefined, () => setTimeout(fertig, 0)));
    }

    pruefen = async (ips: string[], eingabe: Eingabe): Promise<void> => {
        const socket = this.props.oContext?.socket;
        const ziel = `${this.props.oContext?.adapterName}.${this.props.oContext?.instance}`;
        const { quelle } = this.angaben();
        this.setState({ laeuft: ips });
        // nacheinander: jede Antwort aendert das Formular
        for (const ip of ips) {
            let a: Antwort | null = null;
            try {
                a = (await socket.sendTo(ziel, 'modulPasswortPruefen', { ip, ...eingabe, adresse: this.daten().moduleAddress || '' })) as Antwort;
            } catch {
                a = null;
            }
            const ergebnis: Ergebnis = {
                ok: !!a?.ok,
                text: a?.text || text(I18n.getLanguage(), 'keineAntwort'),
                name: a?.name,
                zweites: a?.schutz === 'einst' && !!a.webOk,
            };
            this.setState(z => ({ ergebnisse: { ...z.ergebnisse, [ip]: ergebnis }, laeuft: z.laeuft.filter(x => x !== ip) }));
            if (!a?.ok) {
                continue;
            }
            const neu: Record<string, unknown> = quelle === '_found' ? {} : { [quelle]: '' };
            if (a.id && a.felder?.length) {
                const antwort = { id: a.id, name: a.name || '', felder: a.felder };
                neu.modulPasswoerter = JSON.stringify(eintragen(listeLesen(this.daten().modulPasswoerter), antwort, eingabe));
            }
            if (a.zeilen) {
                neu._found = a.zeilen;
            }
            await this.setzen(neu);
        }
    };

    entfernen = (id: string): void => {
        const neu = listeLesen(this.daten().modulPasswoerter).filter(e => e.id !== id);
        void this.onChange('modulPasswoerter', neu.length ? JSON.stringify(neu) : '');
    };

    renderItem(): React.JSX.Element {
        const { quelle, liste } = this.angaben();
        const d = this.daten();
        return (
            <ModulpasswortAnsicht
                module={geschuetzte(d[quelle])}
                gespeichert={listeLesen(d.modulPasswoerter)}
                ergebnisse={this.state?.ergebnisse || {}}
                laeuft={this.state?.laeuft || []}
                mitListe={liste}
                sprache={I18n.getLanguage()}
                dunkel={(this.props.oContext?.themeType || this.props.oContext?.theme?.palette?.mode) === 'dark'}
                onPruefen={(ips, eingabe) => void this.pruefen(ips, eingabe)}
                onEntfernen={this.entfernen}
            />
        );
    }
}

export default Modulpasswort;
