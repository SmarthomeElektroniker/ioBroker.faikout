/*
 * Reiter "Zeitplaene": die Wochenplaene aller Geraete auf einen Blick - je Geraet eine Zeile mit
 * Wochenvorschau, Status, Schalter und dem Knopf "Wochenplan bearbeiten". Der Editor selbst ist die
 * vorhandene Seite admin/wochenplan.html; sie laeuft hier als iframe in einem eigenen Dialog.
 *
 * Zwei Wege, zwei Wirkungen - das steht sichtbar oben:
 *   - Wochenplan eines Geraets: Datenpunkt regulation.schedule.weekJson, wirkt SOFORT (sendTo).
 *   - Vorlage (regelPlanVorlage): Formularwert, gilt erst mit "Speichern" der Instanz (onChange).
 *
 * Format eines Plans (weekJson): sieben Tage Mo..So, je Tag Schaltpunkte {t: Minute, s: Stufen-ID};
 * was vor dem ersten Punkt eines Tages gilt, kommt vom letzten Punkt davor (ueber So -> Mo hinweg).
 */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
    Box,
    Button,
    CircularProgress,
    Dialog,
    DialogActions,
    DialogContent,
    DialogTitle,
    FormControlLabel,
    Switch,
    Tooltip,
    Typography,
    useMediaQuery,
} from '@mui/material';
import { I18n } from '@iobroker/gui-components';
import { ConfigGeneric, ConfigPanel, type ConfigGenericProps, type ConfigGenericState } from '@iobroker/json-config';

import Werkzeugleiste from './Werkzeugleiste';
import { StufenAnsicht, zahl } from './Stufen';
import { text as uebersetzt, TEXTE, type Schluessel } from './Zeitplaene.texte';
import { t as ueText } from './Ueberschuss.texte';

export interface Stufe {
    id: string;
    name: string;
    /** Balkenfarbe; optional getrennt fuer hell/dunkel */
    farbe?: string | { hell?: string; dunkel?: string };
    farbeDunkel?: string;
    soll?: number;
    power?: boolean;
    mode?: string;
    fan?: string;
    deckel?: number;
    /** steht im Formular, ist aber noch nicht gespeichert */
    neu?: boolean;
}
export interface Balken {
    von: number;
    bis: number;
    stufe: string;
}
export interface PlanGeraet {
    id: string;
    name: string;
    /** woher die Temperaturstufen dieser Anlage stammen: eigene oder die der Vorlage */
    stufenQuelle?: 'vorlage' | 'eigen';
    /** IDs der Stufen, die der hinterlegte Plan (und die Abwesenheit) nennt */
    planStufen?: string[];
    /** nur die Stufen des Wochenplans bzw. die Stufe der Abwesenheit */
    wochenStufen?: string[];
    abwesenheitStufe?: string;
    /** laeuft gerade eine Abwesenheit: ihr Ende (ms) */
    abwesendBis?: number | null;
    /** entfernte Stufen, die der Adapter beim "Speichern" der Instanz im Plan ersetzt */
    ersatz?: { von: string; nach: string; vonName?: string; nachName?: string }[];
    planAktiv: boolean;
    /** die Anlage meldet "powerful": ihre Temperaturstufen bieten "Powerful beim Start der Stufe" an */
    powerful?: boolean;
    planFehlt: boolean;
    /** Plan hinterlegt, aber nicht lesbar: Klartext des Adapters */
    planFehler?: string;
    naechster: number | null;
    naechsteStufe: string;
    naechsteStufeName?: string;
    stufe: string;
    stufeName?: string;
    woche: Balken[][];
}
export interface PlanListe {
    sprache?: string;
    stufen?: Record<string, Stufe[]>;
    geraete: PlanGeraet[];
    /** Werksplan mit den Stufen der Vorlage, vom Adapter gerechnet */
    werksplan?: { week?: string; woche?: Balken[][] };
}
/** Raum und Anlage je Geraet aus "regelUebersicht" (lib/zeitplaene.js uebersicht) - nur Anzeige */
export interface RaumStand {
    id: string;
    raum: number | null;
    raumQuelle?: string;
    anlageSoll?: number | null;
    korrektur?: number | null;
    /** Statuszeile der Sensorkorrektur, vom Adapter in der Systemsprache */
    korrStatus?: string;
    an?: boolean;
    ueAktiv?: boolean;
}
/** Felder einer Geraetezeile (regelGeraete), gezeichnet vom Admin (ConfigPanel) - Raumsensor bzw. Schutz */
export type FelderZeichnen = (geraet: { id: string; name: string }, art: 'raum' | 'schutz') => React.ReactNode;
/** Befehl an den Adapter; lehnt mit Error(Text) ab bei {error}, fehlender Antwort oder Zeitablauf. */
export type Senden = (befehl: string, nachricht: Record<string, unknown>) => Promise<any>;

const TAG = 1440;
const ABFRAGE_MS = 30000;
/** Takt, solange noch kein Geraet in der Liste steht (Adapter gerade gestartet) */
const ABFRAGE_LEER_MS = 3000;
const ANTWORT_MS = 15000;

/** Farben des Editors (lib/oberflaeche.js SZENEN_FARBEN): hell -> dunkel, fuer das dunkle Thema. */
const HELL_ZU_DUNKEL: Record<string, string> = {
    '#a3492f': '#d4896b',
    '#4a7350': '#8fb391',
    '#3e5c8a': '#8ea6cf',
    '#6b6b6b': '#a0a0a0',
    '#7a4a8c': '#c09ad0',
    '#2f7a7a': '#7fc4c4',
    '#8a6a1f': '#d3b56a',
    '#8c2336': '#dd8fa0',
    '#55687a': '#9eacb9',
};
/** Werksstufen - nur fuer die Vorschau der Vorlage, solange der Adapter nicht antwortet. */
const WERK_STUFEN: Stufe[] = [
    { id: 'komfort', name: 'Komfort', farbe: '#a3492f', soll: 21, power: true },
    { id: 'absenken', name: 'Absenken', farbe: '#4a7350', soll: 19, power: true },
    { id: 'abwesend', name: 'Abwesend', farbe: '#3e5c8a', soll: 17, power: true },
    { id: 'aus', name: 'Aus', farbe: '#6b6b6b', soll: 17, power: false },
];
const OHNE_FARBE = '#8a8a8a';
/** Kennung der Vorlage in den sendTo-Befehlen (lib/zeitplaene.js VORLAGE) */
const VORLAGE = 'vorlage';

type Punkt = { t: number; s: string };
type Plan = Punkt[][];

/** Liest einen Plan (JSON-Text oder Liste); null, wenn es kein Wochenplan ist. Leere Plaene gelten nicht. */
export function planLesen(roh: unknown): Plan | null {
    let p = roh;
    if (typeof roh === 'string') {
        if (!roh.trim()) {
            return null;
        }
        try {
            p = JSON.parse(roh);
        } catch {
            return null;
        }
    }
    if (!Array.isArray(p) || p.length !== 7) {
        return null;
    }
    const plan: Plan = [];
    for (const tag of p) {
        if (!Array.isArray(tag)) {
            return null;
        }
        const punkte: Punkt[] = [];
        for (const e of tag) {
            const t = Math.round(Number(e && e.t));
            const s = String((e && e.s) || '');
            if (!Number.isFinite(t) || t < 0 || t >= TAG || !s) {
                return null;
            }
            punkte.push({ t, s });
        }
        punkte.sort((a, b) => a.t - b.t);
        plan.push(punkte.filter((e, i) => i === punkte.length - 1 || punkte[i + 1].t !== e.t));
    }
    return plan.some(tag => tag.length) ? plan : null;
}

/** Plan -> Balken je Tag (fuer die Vorschau). */
export function planZuWoche(plan: Plan): Balken[][] {
    let gilt = '';
    for (let d = 6; d >= 0 && !gilt; d--) {
        if (plan[d].length) {
            gilt = plan[d][plan[d].length - 1].s;
        }
    }
    return plan.map(tag => {
        const balken: Balken[] = [];
        let von = 0;
        for (const p of tag) {
            if (p.t > von) {
                balken.push({ von, bis: p.t, stufe: gilt });
            }
            von = p.t;
            gilt = p.s;
        }
        balken.push({ von, bis: TAG, stufe: gilt });
        return balken;
    });
}

/** Balken -> Plantext (Rueckfall fuer "Kopieren", bis wochenplanKopie geantwortet hat). */
export function wocheZuText(woche: Balken[][]): string {
    return JSON.stringify(
        [0, 1, 2, 3, 4, 5, 6].map(d =>
            (Array.isArray(woche[d]) ? woche[d] : []).map(b => ({ t: Math.max(0, Math.min(TAG - 1, b.von)), s: b.stufe })),
        ),
    );
}

/** Werksplan wie wochenplan.vorgabePlan (lib/regel/wochenplan.js): werktags morgens und abends, am Wochenende tagsueber. */
export function werksplan(stufen: Stufe[]): Plan {
    const ids = stufen.map(s => s.id);
    const k = ids.includes('komfort') ? 'komfort' : ids[0] || 'komfort';
    const a = ids.includes('absenken') ? 'absenken' : ids[Math.min(1, ids.length - 1)] || 'absenken';
    const wt = (): Punkt[] => [
        { t: 0, s: a },
        { t: 360, s: k },
        { t: 510, s: a },
        { t: 990, s: k },
        { t: 1320, s: a },
    ];
    const we = (): Punkt[] => [
        { t: 0, s: a },
        { t: 450, s: k },
        { t: 1380, s: a },
    ];
    return [wt(), wt(), wt(), wt(), wt(), we(), we()];
}

const hhmm = (m: number): string => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

function tagName(d: number, sprache: string, stil: 'short' | 'long' = 'short'): string {
    try {
        // der 1.1.2024 war ein Montag
        return new Intl.DateTimeFormat(sprache, { weekday: stil }).format(new Date(2024, 0, 1 + d));
    } catch {
        return ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][d];
    }
}

function farbeVon(stufe: Stufe | undefined, dunkel: boolean): string {
    if (!stufe || !stufe.farbe) {
        return OHNE_FARBE;
    }
    if (typeof stufe.farbe === 'object') {
        return (dunkel ? stufe.farbe.dunkel : stufe.farbe.hell) || stufe.farbe.hell || stufe.farbe.dunkel || OHNE_FARBE;
    }
    if (dunkel) {
        return stufe.farbeDunkel || HELL_ZU_DUNKEL[stufe.farbe.toLowerCase()] || stufe.farbe;
    }
    return stufe.farbe;
}

function stufenText(stufe: Stufe | undefined, id: string, sprache: string, name = ''): string {
    if (!stufe) {
        return name || id;
    }
    if (stufe.power === false || !Number.isFinite(Number(stufe.soll))) {
        return stufe.name || id;
    }
    let grad = String(stufe.soll);
    try {
        grad = Number(stufe.soll).toLocaleString(sprache, { maximumFractionDigits: 1 });
    } catch {
        // unbekannte Sprache
    }
    // geschuetztes Leerzeichen: "21,5 °C" bricht nie zwischen Zahl und Einheit um
    return `${stufe.name || id} ${grad}\u00a0°C`;
}

/** "heute 16:30", "morgen 06:00", "Sa 07:30" */
function zeitText(ms: number, sprache: string, tx: (s: Schluessel, ...w: (string | number)[]) => string): string {
    const d = new Date(ms);
    const heute = new Date();
    const tage = Math.round(
        (new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() -
            new Date(heute.getFullYear(), heute.getMonth(), heute.getDate()).getTime()) /
            86400000,
    );
    const uhr = hhmm(d.getHours() * 60 + d.getMinutes());
    const tag = tage === 0 ? tx('heute') : tage === 1 ? tx('morgen') : tagName((d.getDay() + 6) % 7, sprache);
    return `${tag} ${uhr}`;
}

/** Die Woche als sieben schmale Zeilen mit farbigen Balken, Zeitachse, Legende und "jetzt"-Marke. */
export function Wochenvorschau(props: {
    woche: Balken[][] | null;
    stufen: Stufe[];
    dunkel: boolean;
    sprache: string;
    name: string;
    /** Marke "jetzt" zeigen (nicht bei der Vorlage) */
    mitJetzt: boolean;
    jetzt: Date;
    /** Legende mit allen Stufen der Liste, nicht nur den im Plan benutzten (eigene Stufen einer Anlage) */
    alleStufen?: boolean;
}): React.JSX.Element {
    const { sprache, dunkel } = props;
    const tx = (s: Schluessel, ...w: (string | number)[]): string => uebersetzt(sprache, s, ...w);
    const nach = useMemo(() => new Map(props.stufen.map(s => [s.id, s])), [props.stufen]);
    const heute = (props.jetzt.getDay() + 6) % 7;
    const minute = props.jetzt.getHours() * 60 + props.jetzt.getMinutes();
    const woche = props.woche;
    const benutzt: string[] = [];
    for (const tag of woche || []) {
        for (const b of Array.isArray(tag) ? tag : []) {
            if (!benutzt.includes(b.stufe)) {
                benutzt.push(b.stufe);
            }
        }
    }
    // Legende in der Reihenfolge der Stufen, unbekannte IDs hinten
    const legende = [
        ...props.stufen.map(s => s.id).filter(id => props.alleStufen || benutzt.includes(id)),
        ...benutzt.filter(id => !nach.has(id)),
    ];
    return (
        <Box
            className="fk-zp-vorschau"
            role="img"
            aria-label={tx('vorschau', props.name)}
            sx={{ minWidth: 0 }}
        >
            {[0, 1, 2, 3, 4, 5, 6].map(d => (
                <Box
                    key={d}
                    className={`fk-zp-tag${props.mitJetzt && d === heute ? ' fk-zp-heute' : ''}`}
                    sx={{ display: 'flex', alignItems: 'center', gap: '6px', height: 12 }}
                >
                    <Box
                        component="span"
                        sx={{
                            width: 24,
                            flex: '0 0 24px',
                            fontSize: 10.5,
                            lineHeight: 1,
                            color: props.mitJetzt && d === heute ? 'text.primary' : 'text.secondary',
                            fontWeight: props.mitJetzt && d === heute ? 700 : 400,
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                        }}
                    >
                        {tagName(d, sprache)}
                    </Box>
                    <Box
                        className="fk-zp-spur"
                        sx={{
                            position: 'relative',
                            flex: '1 1 auto',
                            height: 9,
                            borderRadius: '2px',
                            bgcolor: 'action.hover',
                            border: woche ? 'none' : '1px dashed',
                            borderColor: 'divider',
                            boxSizing: 'border-box',
                        }}
                    >
                        {(woche && Array.isArray(woche[d]) ? woche[d] : []).map((b, i) => (
                            <Box
                                key={i}
                                className="fk-zp-balken"
                                data-stufe={b.stufe}
                                title={`${tagName(d, sprache, 'long')} ${hhmm(b.von)}–${b.bis >= TAG ? '24:00' : hhmm(b.bis)} · ${stufenText(nach.get(b.stufe), b.stufe, sprache)}`}
                                sx={{
                                    position: 'absolute',
                                    top: 0,
                                    bottom: 0,
                                    left: `${(b.von / TAG) * 100}%`,
                                    width: `${(Math.max(0, b.bis - b.von) / TAG) * 100}%`,
                                    bgcolor: farbeVon(nach.get(b.stufe), dunkel),
                                    borderLeft: i ? '1px solid' : 'none',
                                    borderColor: 'background.paper',
                                    boxSizing: 'border-box',
                                    '&:first-of-type': { borderRadius: '2px 0 0 2px' },
                                    '&:last-of-type': { borderRadius: '0 2px 2px 0' },
                                }}
                            />
                        ))}
                        {props.mitJetzt && woche && d === heute ? (
                            <Box
                                className="fk-zp-jetzt"
                                title={`${tx('jetzt')} ${hhmm(minute)}`}
                                sx={{
                                    position: 'absolute',
                                    top: -3,
                                    bottom: -3,
                                    left: `calc(${(minute / TAG) * 100}% - 1px)`,
                                    width: '2px',
                                    bgcolor: 'text.primary',
                                    boxShadow: theme => `0 0 0 1px ${theme.palette.background.paper}`,
                                    borderRadius: '1px',
                                    pointerEvents: 'none',
                                }}
                            />
                        ) : null}
                    </Box>
                </Box>
            ))}
            <Box
                aria-hidden="true"
                sx={{
                    position: 'relative',
                    ml: '30px',
                    height: 13,
                    fontSize: 10,
                    color: 'text.secondary',
                }}
            >
                {[0, 6, 12, 18, 24].map(h => (
                    <Box
                        key={h}
                        component="span"
                        sx={{
                            position: 'absolute',
                            top: 2,
                            left: `${(h / 24) * 100}%`,
                            transform: h === 0 ? 'none' : h === 24 ? 'translateX(-100%)' : 'translateX(-50%)',
                            lineHeight: 1,
                        }}
                    >
                        {h}
                    </Box>
                ))}
            </Box>
            {woche ? (
                <Box
                    className="fk-zp-legende"
                    sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 1.5, rowGap: 0.25, mt: 0.5, fontSize: 12, color: 'text.secondary' }}
                >
                    {legende.map(id => (
                        <Box
                            key={id}
                            component="span"
                            className="fk-zp-legende-stufe"
                            data-stufe={id}
                            sx={{ display: 'inline-flex', alignItems: 'center', gap: '5px', whiteSpace: 'nowrap' }}
                        >
                            <Box
                                component="span"
                                sx={{ width: 10, height: 10, borderRadius: '2px', bgcolor: farbeVon(nach.get(id), dunkel) }}
                            />
                            {stufenText(nach.get(id), id, sprache)}
                        </Box>
                    ))}
                    {props.mitJetzt ? (
                        <Box
                            component="span"
                            sx={{ display: 'inline-flex', alignItems: 'center', gap: '5px', whiteSpace: 'nowrap' }}
                        >
                            <Box
                                component="span"
                                sx={{ width: '2px', height: 12, bgcolor: 'text.primary', borderRadius: '1px' }}
                            />
                            {tx('jetzt')}
                        </Box>
                    ) : null}
                </Box>
            ) : null}
        </Box>
    );
}

/** Kasten fuer Hinweise und Fehler - nie leer lassen, immer sagen, was los ist. */
function Meldung(props: {
    art: 'info' | 'fehler' | 'neutral';
    klasse: string;
    children: React.ReactNode;
    knopf?: { text: string; onClick: () => void };
}): React.JSX.Element {
    const farbe = props.art === 'fehler' ? 'error.main' : props.art === 'info' ? 'info.main' : 'divider';
    return (
        <Box
            className={props.klasse}
            role={props.art === 'fehler' ? 'alert' : 'note'}
            sx={{
                display: 'flex',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 1,
                px: 1.5,
                py: 1,
                borderRadius: '6px',
                border: '1px solid',
                borderColor: farbe,
                borderLeftWidth: 4,
                color: props.art === 'fehler' ? 'error.main' : 'text.primary',
                fontSize: '0.92em',
                lineHeight: 1.4,
            }}
        >
            <Box sx={{ flex: '1 1 240px', minWidth: 0, overflowWrap: 'anywhere' }}>{props.children}</Box>
            {props.knopf ? (
                <Button
                    size="small"
                    variant="outlined"
                    color={props.art === 'fehler' ? 'error' : 'primary'}
                    onClick={props.knopf.onClick}
                >
                    {props.knopf.text}
                </Button>
            ) : null}
        </Box>
    );
}

interface DialogStand {
    id: string;
    name: string;
    url: string;
    token: string;
    phase: 'bearbeiten' | 'frage';
    laeuft: boolean;
    fehler: string;
}

export interface AnsichtProps {
    /** Formularwert regelPlanVorlage (JSON-Text, leer = Werksplan) */
    vorlage: unknown;
    onVorlage: (text: string) => void;
    /** Temperaturstufen der Vorlage, wie sie im Formular stehen (regelStufen) - auch ungespeichert */
    stufenFormular?: unknown;
    /** Geraetezeilen des Formulars (regelGeraete): eigene Stufen der Anlagen - auch ungespeichert */
    geraeteFormular?: unknown;
    /**
     * Schreibt die eigenen Stufen einer Anlage ins Formular (gilt mit "Speichern" der Instanz); leere Liste =
     * es gilt wieder die Vorlage. Ohne diese Funktion sind die Stufen je Anlage nur Anzeige.
     */
    onGeraetStufen?: (geraet: { id: string; name: string }, stufen: Record<string, unknown>[], ersatz?: Record<string, string>) => void;
    /** meldet eine ungueltige Stufenliste einer Anlage ('' = in Ordnung) */
    onStufenFehler?: (id: string, meldung: string) => void;
    /** Farben des Admin-Themas fuer die Stufenkarten */
    farben?: { flaeche: string; fokus: string; fehler: string };
    /** Raumsensor und Frostschutz der Anlage (Felder ihrer Zeile in regelGeraete); ohne: keine Bloecke */
    felder?: FelderZeichnen;
    /** Formularwerte des Solarueberschusses (regelUeberschussAktiv, regelUeberschussBetrieb) */
    ueberschuss?: { aktiv: boolean; betrieb: string };
    /** Instanz laeuft */
    alive: boolean;
    senden: Senden | null;
    dunkel: boolean;
    sprache: string;
}

/** Die ganze Ansicht - ohne jsonConfig, damit sie sich einzeln rendern und pruefen laesst. */
export function ZeitplaeneAnsicht(props: AnsichtProps): React.JSX.Element {
    const { senden, alive, dunkel } = props;
    const [liste, setListe] = useState<PlanListe | null>(null);
    const [raeume, setRaeume] = useState<Record<string, RaumStand>>({});
    const [ladeFehler, setLadeFehler] = useState('');
    const [fehler, setFehler] = useState<Record<string, string>>({});
    const [arbeitet, setArbeitet] = useState<Record<string, boolean>>({});
    const [kopien, setKopien] = useState<Record<string, { stand: string; week: string }>>({});
    const [dialog, setDialog] = useState<DialogStand | null>(null);
    // aufgeklappte Stufen je Anlage
    const [stufenOffen, setStufenOffen] = useState<Record<string, boolean>>({});
    // "Raumsensor und Schutz" je Anlage: bei EINER Anlage offen, bei mehreren zugeklappt (die Seite bleibt kurz,
    // jede Anlage ist ein klar abgesetzter Block); was der Nutzer auf- oder zuklappt, gilt
    const [detailsOffen, setDetailsOffen] = useState<Record<string, boolean>>({});
    const [jetzt, setJetzt] = useState(() => new Date());
    // schmal anfangen: ein zu breiter erster Aufbau weitet auf dem Handy die Seite, und die Messung bliebe breit
    const [breite, setBreite] = useState(0);
    const rahmen = useRef<HTMLDivElement | null>(null);
    const lebt = useRef(true);
    const gefragt = useRef<Record<string, string>>({});
    const handy = useMediaQuery('(max-width:600px)');

    // Texte der Komponente folgen der Sprache des Admins (wie alle anderen Komponenten der Seite); die
    // Systemsprache aus der Antwort des Adapters ist nur der Rueckfall. Namen der Stufen kommen vom Adapter.
    const sprache = props.sprache || (liste && liste.sprache) || 'en';
    const tx = useCallback((s: Schluessel, ...w: (string | number)[]): string => uebersetzt(sprache, s, ...w), [sprache]);

    useEffect(() => {
        lebt.current = true;
        return () => {
            lebt.current = false;
        };
    }, []);
    useLayoutEffect(() => {
        const el = rahmen.current;
        if (!el || typeof ResizeObserver === 'undefined') {
            return undefined;
        }
        const messen = (): void => setBreite(el.clientWidth || 0);
        const waechter = new ResizeObserver(messen);
        waechter.observe(el);
        messen();
        return () => waechter.disconnect();
    }, []);
    useEffect(() => {
        const takt = setInterval(() => setJetzt(new Date()), 60000);
        return () => clearInterval(takt);
    }, []);

    // Die Temperaturstufen, wie sie im Formular stehen (auch ungespeichert): Der Adapter rechnet daraus
    // Namen, Reihenfolge und Farben - fuer diese Liste UND fuer den Editor. So zeigen die Karten der
    // Stufen, die Vorschau hier und der Editor immer dasselbe.
    const formularText = useMemo(
        () =>
            JSON.stringify({
                regelStufen: Array.isArray(props.stufenFormular) ? props.stufenFormular : [],
                regelGeraete: (Array.isArray(props.geraeteFormular) ? props.geraeteFormular : [])
                    .filter(z => z && typeof z === 'object')
                    .map((z: Record<string, unknown>) => ({
                        geraet: z.geraet,
                        stufen: Array.isArray(z.stufen) ? z.stufen : [],
                        // Ersatzwahl beim Zuruecksetzen der eigenen Stufen: damit rechnet die Vorschau des Adapters
                        ...(z.stufenErsatz && typeof z.stufenErsatz === 'object' ? { stufenErsatz: z.stufenErsatz } : {}),
                    })),
            }),
        [props.stufenFormular, props.geraeteFormular],
    );
    const formularRef = useRef(formularText);
    formularRef.current = formularText;

    const laden = useCallback(async (): Promise<void> => {
        if (!senden) {
            return;
        }
        try {
            const antwort = await senden('zeitplaeneListe', { formular: JSON.parse(formularRef.current) });
            if (!antwort || !Array.isArray(antwort.geraete)) {
                throw new Error(uebersetzt(sprache, 'keineAntwort'));
            }
            if (lebt.current) {
                setListe(antwort as PlanListe);
                setLadeFehler('');
                setJetzt(new Date());
            }
            // Raum und Anlage (nur Anzeige im Kopf der Karte) - ein Fehler hier stoert die Liste nicht
            senden('regelUebersicht', {})
                .then(u => {
                    if (lebt.current && u && Array.isArray(u.geraete)) {
                        setRaeume(Object.fromEntries((u.geraete as RaumStand[]).map(g => [g.id, g])));
                    }
                })
                .catch(() => undefined);
        } catch (e) {
            if (lebt.current) {
                setLadeFehler(e instanceof Error && e.message ? e.message : String(e));
            }
        }
    }, [senden, sprache]);

    // beim Oeffnen, alle 30 s und (ueber laden()) nach jeder Aktion
    const ladenRef = useRef(laden);
    ladenRef.current = laden;
    useEffect(() => {
        if (!alive || !senden) {
            setListe(null);
            setLadeFehler('');
            return undefined;
        }
        void ladenRef.current();
        const takt = setInterval(() => void ladenRef.current(), ABFRAGE_MS);
        return () => clearInterval(takt);
    }, [alive, senden]);
    // Stufe angelegt, umbenannt, entfernt oder eigene Stufen einer Anlage entstanden/verworfen: gleich neu fragen (kurz
    // warten, solange gezogen oder getippt wird)
    const ersterStand = useRef(formularText);
    useEffect(() => {
        if (!alive || !senden || ersterStand.current === formularText) {
            return undefined;
        }
        ersterStand.current = '';
        const uhr = setTimeout(() => void ladenRef.current(), 250);
        return () => clearTimeout(uhr);
    }, [formularText, alive, senden]);
    // Nach "Speichern" startet der Adapter neu: bis sich die Module wieder gemeldet haben, ist die Liste
    // leer. Dann in kurzem Takt nachfragen statt eine halbe Minute "Noch keine Geraete" zu zeigen.
    const ohneGeraete = !!alive && !!senden && (!liste || !liste.geraete.length);
    useEffect(() => {
        if (!ohneGeraete) {
            return undefined;
        }
        const takt = setInterval(() => void ladenRef.current(), ABFRAGE_LEER_MS);
        return () => clearInterval(takt);
    }, [ohneGeraete]);

    // exakter Plantext je Geraet fuer "Kopieren" - nur wenn sich der Plan geaendert hat
    useEffect(() => {
        if (!senden || !liste) {
            return;
        }
        for (const g of liste.geraete) {
            const stand = g.planFehlt ? '' : JSON.stringify(g.woche);
            if (!stand || gefragt.current[g.id] === stand) {
                continue;
            }
            gefragt.current[g.id] = stand;
            senden('wochenplanKopie', { device: g.id })
                .then(a => {
                    if (lebt.current && a && typeof a.week === 'string' && a.week) {
                        setKopien(alt => ({ ...alt, [g.id]: { stand, week: a.week } }));
                    }
                })
                .catch(() => {
                    // der Rueckfall (aus den Balken) bleibt
                });
        }
    }, [liste, senden]);

    const stufenVorlage: Stufe[] = (liste && liste.stufen && Array.isArray(liste.stufen.vorlage) && liste.stufen.vorlage.length
        ? liste.stufen.vorlage
        : WERK_STUFEN) as Stufe[];
    const stufenVon = (id: string): Stufe[] =>
        liste && liste.stufen && Array.isArray(liste.stufen[id]) && liste.stufen[id].length ? liste.stufen[id] : stufenVorlage;

    // ---------- Vorlage (Formularwert) ----------
    const vorlageRoh = typeof props.vorlage === 'string' ? props.vorlage : props.vorlage ? JSON.stringify(props.vorlage) : '';
    const vorlageEigen = vorlageRoh.trim() !== '';
    const vorlagePlan = vorlageEigen ? planLesen(vorlageRoh) : null;
    const werkVomAdapter = liste && liste.werksplan && planLesen(liste.werksplan.week) ? String(liste.werksplan.week) : '';
    const werkText = useMemo(
        () => JSON.stringify(planLesen(werkVomAdapter) || werksplan(stufenVorlage)),
        [werkVomAdapter, stufenVorlage],
    );
    const vorlageText = vorlagePlan ? JSON.stringify(vorlagePlan) : werkText;
    const vorlageWoche = useMemo(() => planZuWoche(planLesen(vorlageText) as Plan), [vorlageText]);

    const vorlageEinfuegen = (inhalt: unknown): void => {
        if (inhalt === '' || inhalt === null || inhalt === undefined) {
            setFehler(f => ({ ...f, vorlage: '' }));
            props.onVorlage('');
            return;
        }
        const plan = planLesen(inhalt);
        if (!plan) {
            setFehler(f => ({ ...f, vorlage: tx('einfuegenUngueltig') }));
            return;
        }
        setFehler(f => ({ ...f, vorlage: '' }));
        const neu = JSON.stringify(plan);
        props.onVorlage(neu === werkText ? '' : neu);
    };

    // ---------- Aktionen am Geraet (wirken sofort) ----------
    const aktion = async (id: string, befehl: string, nachricht: Record<string, unknown>): Promise<any> => {
        if (!senden) {
            return null;
        }
        setArbeitet(a => ({ ...a, [id]: true }));
        setFehler(f => ({ ...f, [id]: '' }));
        try {
            return await senden(befehl, { device: id, ...nachricht });
        } catch (e) {
            if (lebt.current) {
                setFehler(f => ({ ...f, [id]: tx('fehlerAktion', e instanceof Error && e.message ? e.message : String(e)) }));
            }
            return null;
        } finally {
            if (lebt.current) {
                setArbeitet(a => ({ ...a, [id]: false }));
            }
            await laden();
        }
    };
    /**
     * Schreibt einen Plan sofort ins Geraet. Das Ergebnis (true = geschrieben) geht an die Knopfleiste:
     * sie bestaetigt erst danach - lehnt der Adapter den Plan ab, steht nur die Fehlermeldung da.
     */
    const planSchreiben = async (id: string, inhalt: unknown): Promise<boolean> => {
        const week =
            inhalt === null || inhalt === undefined ? '' : typeof inhalt === 'string' ? inhalt : JSON.stringify(inhalt);
        if (week && !planLesen(week)) {
            setFehler(f => ({ ...f, [id]: tx('einfuegenUngueltig') }));
            return false;
        }
        // Der kopierte Plan nennt Stufen, die es bei dieser Anlage nicht gibt (z. B. eigene Stufen der Quelle):
        // gleich hier sagen, welche - mit ihrem Namen, nicht erst der Adapter mit der rohen Kennung.
        if (week) {
            const hier = new Set(stufenVon(id).map(st => st.id));
            const alle = new Map<string, string>();
            for (const l of Object.values((liste && liste.stufen) || {})) {
                for (const st of Array.isArray(l) ? l : []) {
                    alle.set(st.id, st.name || st.id);
                }
            }
            let genannt: string[] = [];
            try {
                genannt = (JSON.parse(week) as { s?: string }[][]).flat().map(p => String((p && p.s) || ''));
            } catch {
                genannt = [];
            }
            const fremd = [...new Set(genannt)].filter(x => x && !hier.has(x));
            if (fremd.length) {
                setFehler(f => ({ ...f, [id]: tx('einfuegenFremdeStufen', fremd.map(x => alle.get(x) || x).join(', ')) }));
                return false;
            }
        }
        return (await aktion(id, 'wochenplanEinfuegen', { week })) !== null;
    };
    const schalten = (g: PlanGeraet, an: boolean): void => {
        // sofort zeigen, die naechste Liste bestaetigt oder korrigiert
        setListe(l => (l ? { ...l, geraete: l.geraete.map(x => (x.id === g.id ? { ...x, planAktiv: an } : x)) } : l));
        void aktion(g.id, 'wochenplanSchalten', { aktiv: an });
    };
    const oeffnen = async (g: { id: string; name: string }): Promise<void> => {
        // Der Editor bekommt den Stand des Formulars mit (auch ungespeichert): die Temperaturstufen, die
        // fuer dieses Geraet gelten, und den Plan der Vorlage. Der Adapter waehlt daraus wie fuer die Liste.
        const formular = { ...JSON.parse(formularRef.current), regelPlanVorlage: vorlageRoh };
        const a = await aktion(
            g.id,
            'wochenplanOeffnen',
            g.id === VORLAGE
                ? // leer heisst Werksplan: der Editor zeigt, was gilt - nicht eine leere Woche
                  { week: vorlageText, formular }
                : { formular },
        );
        if (a && lebt.current) {
            if (typeof a.url === 'string' && a.url && typeof a.token === 'string' && a.token) {
                setDialog({ id: g.id, name: g.name || g.id, url: a.url, token: a.token, phase: 'bearbeiten', laeuft: false, fehler: '' });
            } else {
                setFehler(f => ({ ...f, [g.id]: tx('fehlerAktion', tx('keineAntwort')) }));
            }
        }
    };
    const dialogZu = (): void => {
        setDialog(null);
        void laden();
    };
    const uebernehmen = async (): Promise<void> => {
        if (!dialog || !senden || dialog.laeuft) {
            return;
        }
        const d = dialog;
        setDialog({ ...d, laeuft: true, fehler: '' });
        try {
            const a = await senden('wochenplanSpeichern', { device: d.id, token: d.token });
            if (!lebt.current) {
                return;
            }
            if (d.id === VORLAGE) {
                // nichts geschrieben: der gepruefte Plan geht ins Formular und gilt mit "Speichern" der Instanz
                if (a && typeof a.week === 'string' && planLesen(a.week)) {
                    vorlageEinfuegen(a.week);
                }
                dialogZu();
            } else if (a && a.einschaltenNoetig) {
                setDialog({ ...d, phase: 'frage', laeuft: false, fehler: '' });
                void laden();
            } else {
                dialogZu();
            }
        } catch (e) {
            if (lebt.current) {
                setDialog({ ...d, laeuft: false, fehler: tx('fehlerAktion', e instanceof Error && e.message ? e.message : String(e)) });
            }
        }
    };
    const einschalten = async (): Promise<void> => {
        if (!dialog || !senden || dialog.laeuft) {
            return;
        }
        const d = dialog;
        setDialog({ ...d, laeuft: true, fehler: '' });
        try {
            await senden('wochenplanSchalten', { device: d.id, aktiv: true });
            if (lebt.current) {
                dialogZu();
            }
        } catch (e) {
            if (lebt.current) {
                setDialog({ ...d, laeuft: false, fehler: tx('fehlerAktion', e instanceof Error && e.message ? e.message : String(e)) });
            }
        }
    };

    const schmal = breite < 840;
    const zeileSx = {
        display: 'grid',
        gridTemplateColumns: schmal ? 'minmax(0, 1fr)' : '240px minmax(200px, 1fr) 340px',
        columnGap: 3,
        rowGap: 1.25,
        alignItems: 'start',
        p: schmal ? 1.5 : 2,
        border: '1px solid',
        borderColor: 'divider',
        borderRadius: '8px',
        bgcolor: 'background.paper',
    } as const;
    const nameSx = { fontWeight: 600, fontSize: '1.02em', lineHeight: 1.3, overflowWrap: 'anywhere' } as const;

    const geraeteZeile = (g: PlanGeraet): React.JSX.Element => {
        const stufen = stufenVon(g.id);
        const nach = new Map(stufen.map(s => [s.id, s]));
        const name = g.name || g.id;
        const kopie = kopien[g.id];
        const stand = g.planFehlt ? '' : JSON.stringify(g.woche);
        const inhalt = g.planFehlt ? null : kopie && kopie.stand === stand ? kopie.week : wocheZuText(g.woche);
        const beschaeftigt = !!arbeitet[g.id];
        // Zeile der Anlage im Formular (auch ungespeichert): sie sagt sofort, ob die Anlage eigene Stufen hat
        const gleich = (v: unknown): boolean => {
            const t = String(v ?? '').trim();
            return !!t && (t === g.id || t === g.name);
        };
        const formZeile = (Array.isArray(props.geraeteFormular) ? props.geraeteFormular : []).find(
            (z: unknown) => !!z && typeof z === 'object' && gleich((z as Record<string, unknown>).geraet),
        ) as Record<string, unknown> | undefined;
        const formStufen = formZeile && Array.isArray(formZeile.stufen) ? (formZeile.stufen as unknown[]) : [];
        const eigen = props.onGeraetStufen ? formStufen.length > 0 : g.stufenQuelle === 'eigen';
        const offen = !!stufenOffen[g.id];
        const stufenId = `fk-zp-stufen-${g.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
        // Kopf der Karte: Soll (Wochenplan) − Ist (Raumsensor) → das bekommt die Anlage
        const r = raeume[g.id];
        const zahlText = (n: number, sp: string): string =>
            zahl(Math.round(n * 10) / 10, sp, Number.isInteger(Math.round(n * 10) / 10) ? 0 : 1);
        const grad = (n: number): string => `${zahlText(n, sprache)}\u00a0°C`;
        const stufeJetzt = g.planAktiv && g.stufe ? nach.get(g.stufe) : undefined;
        const sollWert =
            !g.planAktiv || g.planFehlt
                ? tx('kopfPlanAus')
                : stufeJetzt && stufeJetzt.power !== false && Number.isFinite(Number(stufeJetzt.soll))
                  ? grad(Number(stufeJetzt.soll))
                  : stufenText(stufeJetzt, g.stufe, sprache, g.stufeName);
        const sollUnter = g.planAktiv && !g.planFehlt ? stufeJetzt?.name || g.stufeName || g.stufe : '';
        const istWert = r && typeof r.raum === 'number' && Number.isFinite(r.raum) ? grad(r.raum) : tx('kopfKeinWert');
        const korr = r && typeof r.korrektur === 'number' && Number.isFinite(r.korrektur) ? r.korrektur : 0;
        const anlageWert =
            r && r.an === false
                ? tx('kopfAnlageAus')
                : r && typeof r.anlageSoll === 'number' && Number.isFinite(r.anlageSoll)
                  ? grad(r.anlageSoll)
                  : tx('kopfKeinWert');
        const anlageUnter =
            r && r.an !== false && Math.abs(korr) >= 0.05
                ? tx('kopfKorr', `${korr > 0 ? '+' : '−'}${zahlText(Math.abs(korr), sprache)}`)
                : tx('kopfOhneKorr');
        const ue = props.ueberschuss;
        const ueTitel = ueText(sprache, 'titel');
        const ueStand =
            !ue || !ue.aktiv
                ? tx('ueAus', ueTitel)
                : r && r.ueAktiv === false
                  ? tx('uePausiert')
                  : tx(
                        'ueMacht',
                        ueText(
                            sprache,
                            ue.betrieb === 'selbst' ? 'tSelbst' : ue.betrieb === 'nurPv' ? 'tNurPv' : 'tZusatz',
                        ),
                    );
        const blockKopf = (titel: string): React.JSX.Element => (
            <Box
                className="fk-zp-block"
                sx={{
                    fontSize: 12,
                    textTransform: 'uppercase',
                    letterSpacing: '.05em',
                    color: 'text.secondary',
                    fontWeight: 600,
                    mt: 1.5,
                    mb: 0.25,
                }}
            >
                {titel}
            </Box>
        );
        const kachel = (titel: string, wert: string, unter: string, klasse: string): React.JSX.Element => (
            <Box
                className={klasse}
                sx={{
                    flex: '1 1 160px',
                    minWidth: 0,
                    p: 1,
                    border: '1px solid',
                    borderColor: 'divider',
                    borderRadius: '6px',
                }}
            >
                <Box sx={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '.04em', color: 'text.secondary' }}>
                    {titel}
                </Box>
                <Box sx={{ fontSize: 20, fontWeight: 500, lineHeight: 1.3 }}>{wert}</Box>
                <Box sx={{ fontSize: 12, color: 'text.secondary', overflowWrap: 'anywhere' }}>{unter}</Box>
            </Box>
        );
        const zeichen = (z: string): React.JSX.Element => (
            <Box
                component="span"
                aria-hidden="true"
                sx={{ alignSelf: 'center', fontSize: 20, color: 'text.secondary', flex: '0 0 auto' }}
            >
                {z}
            </Box>
        );
        const mehrere = !!liste && liste.geraete.length > 1;
        const detailsAuf = detailsOffen[g.id] ?? !mehrere;
        const planFarbe = g.planFehlt ? 'text.disabled' : g.planAktiv ? 'success.main' : 'text.disabled';
        const planText = g.planFehlt ? (g.planFehler ? tx('planUngueltig') : tx('keinPlan')) : g.planAktiv ? tx('planAktiv') : tx('planAus');
        return (
            <Box
                key={g.id}
                className="fk-zp-zeile fk-zp-geraet"
                data-geraet={g.id}
                sx={{ ...zeileSx, display: 'block', p: 0, overflow: 'hidden', scrollMarginTop: 8 }}
            >
                {/* Kopf der Anlage: Name gross auf eigener Flaeche, rechts der Stand des Wochenplans - bei mehreren
                    Anlagen sieht man sofort, wo eine aufhoert und die naechste beginnt */}
                <Box
                    className="fk-zp-geraetekopf"
                    sx={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        columnGap: 2,
                        rowGap: 0.5,
                        px: schmal ? 1.5 : 2,
                        py: 1,
                        bgcolor: 'action.hover',
                        borderBottom: '1px solid',
                        borderColor: 'divider',
                        borderLeft: '4px solid',
                        borderLeftColor: g.planFehlt || !g.planAktiv ? 'divider' : 'primary.main',
                    }}
                >
                    <Box
                        className="fk-zp-name"
                        sx={{ ...nameSx, fontSize: '1.25em', flex: '1 1 auto' }}
                    >
                        {name}
                    </Box>
                    <Box
                        className="fk-zp-kopfstand"
                        sx={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.9em', color: 'text.secondary' }}
                    >
                        <Box
                            component="span"
                            sx={{
                                width: 9,
                                height: 9,
                                borderRadius: '50%',
                                flex: '0 0 auto',
                                bgcolor: !g.planFehlt && g.planAktiv ? planFarbe : 'transparent',
                                border: '2px solid',
                                borderColor: planFarbe,
                                boxSizing: 'border-box',
                            }}
                        />
                        {planText}
                        {!g.planFehlt && g.planAktiv && g.stufe
                            ? ` · ${tx('jetztStufe', stufenText(nach.get(g.stufe), g.stufe, sprache, g.stufeName))}`
                            : ''}
                    </Box>
                </Box>
                <Box sx={{ p: schmal ? 1.5 : 2, pt: 1 }}>
                {props.felder ? (
                    <>
                        <Box
                            className="fk-zp-kopf"
                            sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'stretch', mt: 0.5 }}
                        >
                            {kachel(tx('kopfSoll'), sollWert, sollUnter || '', 'fk-zp-soll')}
                            {zeichen('−')}
                            {kachel(tx('kopfIst'), istWert, (r && r.raumQuelle) || '', 'fk-zp-ist')}
                            {zeichen('→')}
                            {kachel(tx('kopfAnlage'), anlageWert, anlageUnter, 'fk-zp-anlage')}
                        </Box>
                        {r && r.korrStatus ? (
                            <Box
                                className="fk-zp-korrstatus"
                                sx={{ mt: 1, fontSize: '0.9em', lineHeight: 1.45, color: 'text.secondary', overflowWrap: 'anywhere' }}
                            >
                                {r.korrStatus}
                            </Box>
                        ) : null}
                        {blockKopf(tx('blockPlan'))}
                    </>
                ) : null}
                <Box
                    className="fk-zp-plan"
                    sx={{ ...zeileSx, p: 0, border: 'none', mt: props.felder ? 0.5 : 0.75 }}
                >
                    <Box sx={{ minWidth: 0 }}>
                        {g.planFehlt ? (
                            <Box
                                className="fk-zp-status"
                                sx={{ mt: 0.5, fontSize: '0.9em', lineHeight: 1.45 }}
                            >
                                {/* hinterlegt, aber nicht lesbar (eine Stufe gibt es nicht mehr) ist etwas anderes als "noch keiner" */}
                                <Box sx={{ fontWeight: 600, color: g.planFehler ? 'error.main' : undefined }}>
                                    {g.planFehler ? tx('planUngueltig') : tx('keinPlan')}
                                </Box>
                                <Box sx={{ color: 'text.secondary' }}>
                                    {g.planFehler ? tx('planUngueltigText') : tx('keinPlanText')}
                                </Box>
                            </Box>
                        ) : (
                            <Box
                                className="fk-zp-status"
                                sx={{ mt: 0.5, fontSize: '0.9em', lineHeight: 1.45 }}
                            >
                                <Box sx={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 600 }}>
                                    <Box
                                        component="span"
                                        sx={{
                                            width: 9,
                                            height: 9,
                                            borderRadius: '50%',
                                            flex: '0 0 auto',
                                            bgcolor: g.planAktiv ? 'success.main' : 'transparent',
                                            border: '2px solid',
                                            borderColor: g.planAktiv ? 'success.main' : 'text.disabled',
                                            boxSizing: 'border-box',
                                        }}
                                    />
                                    {g.planAktiv ? tx('planAktiv') : tx('planAus')}
                                </Box>
                                {g.planAktiv && g.stufe ? (
                                    <Box sx={{ color: 'text.secondary' }}>
                                        {tx('jetztStufe', stufenText(nach.get(g.stufe), g.stufe, sprache, g.stufeName))}
                                        {g.abwesendBis ? (
                                            <span className="fk-zp-abwesend">{` · ${tx('abwesenheitBis', zeitText(g.abwesendBis, sprache, tx))}`}</span>
                                        ) : null}
                                    </Box>
                                ) : null}
                                {g.planAktiv && g.naechster ? (
                                    <Box sx={{ color: 'text.secondary' }}>
                                        {tx(
                                            'naechste',
                                            zeitText(g.naechster, sprache, tx),
                                            stufenText(
                                                nach.get(g.naechsteStufe),
                                                g.naechsteStufe,
                                                sprache,
                                                g.naechsteStufeName,
                                            ),
                                        ).replace(' → ', '\u00a0→ ')}
                                    </Box>
                                ) : null}
                            </Box>
                        )}
                        {/* woher die Stufen dieser Anlage stammen - dieselbe Angabe steht im Kopf des Editors */}
                        <Box
                            className="fk-zp-stufenquelle"
                            data-quelle={eigen ? 'eigen' : 'vorlage'}
                            sx={{ mt: 0.5, fontSize: '0.9em', lineHeight: 1.4, color: 'text.secondary' }}
                        >
                            {eigen ? tx('stufenEigen') : tx('stufenVorlage')}
                            {props.onGeraetStufen ? (
                                <Box>
                                    <Button
                                        className="fk-zp-stufen-knopf"
                                        size="small"
                                        color="primary"
                                        aria-expanded={offen}
                                        aria-controls={stufenId}
                                        onClick={() => setStufenOffen(alt => ({ ...alt, [g.id]: !offen }))}
                                        sx={{ textTransform: 'none', ml: '-5px', minHeight: 28, py: 0 }}
                                    >
                                        {offen ? tx('stufenZuklappen') : tx('stufenAnpassen')}
                                    </Button>
                                </Box>
                            ) : null}
                        </Box>
                    </Box>
                    <Wochenvorschau
                        woche={g.planFehlt ? null : g.woche}
                        stufen={stufen}
                        dunkel={dunkel}
                        sprache={sprache}
                        name={name}
                        mitJetzt={!g.planFehlt}
                        jetzt={jetzt}
                        alleStufen={eigen}
                    />
                    <Box
                        sx={{
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: schmal ? 'stretch' : 'flex-start',
                            gap: 0.75,
                            minWidth: 0,
                        }}
                    >
                        <Button
                            className="fk-zp-bearbeiten"
                            variant="contained"
                            color="primary"
                            disabled={beschaeftigt}
                            onClick={() => void oeffnen(g)}
                            sx={{ textTransform: 'none', fontWeight: 600 }}
                        >
                            {g.planFehlt ? tx('anlegen') : tx('bearbeiten')}
                        </Button>
                        <Tooltip
                            disableInteractive
                            title={g.planFehlt && !g.planAktiv ? tx('schalterGesperrt') : ''}
                        >
                            <Box
                                component="span"
                                sx={{ display: 'inline-flex', alignItems: 'center', flexWrap: 'wrap' }}
                            >
                                <FormControlLabel
                                    sx={{ mr: 1, ml: '-4px' }}
                                    control={
                                        <Switch
                                            className="fk-zp-schalter"
                                            size="small"
                                            checked={!!g.planAktiv}
                                            disabled={(g.planFehlt && !g.planAktiv) || beschaeftigt}
                                            onChange={e => schalten(g, e.target.checked)}
                                        />
                                    }
                                    label={<Box sx={{ fontSize: '0.9em' }}>{tx('schalter')}</Box>}
                                />
                                <Box
                                    component="span"
                                    sx={{ fontSize: '0.9em', color: 'text.secondary' }}
                                >
                                    {tx('schalterHinweis')}
                                </Box>
                            </Box>
                        </Tooltip>
                        <Werkzeugleiste
                            art="wochenplan"
                            inhalt={inhalt}
                            onEinfuegen={neu => planSchreiben(g.id, neu)}
                            onZuruecksetzen={() => planSchreiben(g.id, vorlageText)}
                            zuruecksetzenText={tx('vorlageUebernehmen')}
                            // der Plan ist eine Kopie der Vorlage und steht sofort im Geraet - nicht "es gilt wieder die Vorlage"
                            zurueckMeldung={tx('vorlageUebernommen')}
                            istVorlage={false}
                            quelle={name}
                            sprache={sprache}
                        />
                    </Box>
                    {offen && props.onGeraetStufen ? (
                        <Box
                            id={stufenId}
                            className="fk-zp-stufen"
                            data-quelle={eigen ? 'eigen' : 'vorlage'}
                            sx={{
                                gridColumn: '1 / -1',
                                minWidth: 0,
                                borderTop: '1px solid',
                                borderColor: 'divider',
                                pt: 1.25,
                            }}
                        >
                            <Box
                                className="fk-zp-stufen-titel"
                                sx={{ fontWeight: 600, mb: 0.75 }}
                            >
                                {tx('stufenTitel', name, tx(eigen ? 'klammerEigen' : 'klammerGlobal'))}
                            </Box>
                            <StufenAnsicht
                                wert={formStufen}
                                vorlage={props.stufenFormular}
                                jeGeraet
                                ohneEinleitung
                                turbo={g.powerful === true}
                                quelle={name}
                                sprache={sprache}
                                dunkel={dunkel}
                                farben={
                                    props.farben || {
                                        flaeche: dunkel ? '#1e1e1e' : '#fff',
                                        fokus: '#3399cc',
                                        fehler: '#d9534f',
                                    }
                                }
                                onWert={(stufen, _planVorlage, ersatz) =>
                                    props.onGeraetStufen?.({ id: g.id, name }, stufen, ersatz)
                                }
                                // zuruecksetzen, waehrend der Plan eigene Stufen benutzt: vorher nach dem Ersatz fragen
                                planStufen={Array.isArray(g.planStufen) ? g.planStufen : []}
                                // wird die Stufe im Plan DIESER Anlage noch benutzt? (der Adapter nennt die IDs des Plans)
                                benutzung={id =>
                                    Promise.resolve({
                                        vorlage: false,
                                        geraete: Array.isArray(g.planStufen) && g.planStufen.includes(id) ? [name] : [],
                                        plaene:
                                            !Array.isArray(g.wochenStufen) || g.wochenStufen.includes(id) ? [name] : [],
                                        abwesenheiten: g.abwesenheitStufe === id ? [name] : [],
                                    })
                                }
                                onFehler={meldung => props.onStufenFehler?.(g.id, meldung)}
                            />
                            <Box
                                className="fk-zp-stufen-hinweis"
                                sx={{ mt: 0.75, fontSize: '0.85em', color: 'text.secondary' }}
                            >
                                {tx('stufenSpeichern')}
                            </Box>
                        </Box>
                    ) : null}
                    {Array.isArray(g.ersatz) && g.ersatz.length ? (
                        <Box sx={{ gridColumn: '1 / -1' }}>
                            <Meldung
                                art="info"
                                klasse="fk-zp-ersatz"
                            >
                                {g.ersatz
                                    .map(e => tx('ersatzOffen', e.vonName || e.von, e.nachName || e.nach))
                                    .join(' ')}
                            </Meldung>
                        </Box>
                    ) : null}
                    {g.planFehler ? (
                        <Box sx={{ gridColumn: '1 / -1' }}>
                            <Meldung
                                art="fehler"
                                klasse="fk-zp-planfehler"
                            >
                                {g.planFehler}
                            </Meldung>
                        </Box>
                    ) : null}
                    {fehler[g.id] ? (
                        <Box sx={{ gridColumn: '1 / -1' }}>
                            <Meldung
                                art="fehler"
                                klasse="fk-zp-fehler"
                                knopf={{
                                    text: tx('schliessen'),
                                    onClick: () => setFehler(f => ({ ...f, [g.id]: '' })),
                                }}
                            >
                                {fehler[g.id]}
                            </Meldung>
                        </Box>
                    ) : null}
                </Box>
                {props.felder ? (
                    <>
                        {/* Raumsensor und Schutz: aufklappbar (Pfeil), bei mehreren Anlagen zunaechst zu. Zugeklappt
                            bleiben die Felder im Dokument (display none) - ihre Pruefung und ihr Fehlerstand gelten weiter. */}
                        <Box
                            component="button"
                            type="button"
                            className="fk-zp-details-knopf"
                            aria-expanded={detailsAuf}
                            aria-label={tx(detailsAuf ? 'detailsVerbergen' : 'detailsZeigen', name)}
                            onClick={() => setDetailsOffen(d => ({ ...d, [g.id]: !detailsAuf }))}
                            sx={{
                                all: 'unset',
                                boxSizing: 'border-box',
                                cursor: 'pointer',
                                display: 'flex',
                                alignItems: 'center',
                                gap: 1,
                                width: '100%',
                                mt: 1.5,
                                px: 1,
                                py: 0.75,
                                border: '1px solid',
                                borderColor: 'divider',
                                borderRadius: '6px',
                                fontSize: 12,
                                fontWeight: 600,
                                textTransform: 'uppercase',
                                letterSpacing: '.05em',
                                color: 'text.secondary',
                                '&:hover': { bgcolor: 'action.hover' },
                                '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: 1 },
                            }}
                        >
                            <Box
                                component="span"
                                aria-hidden="true"
                                className="fk-zp-details-pfeil"
                                sx={{
                                    display: 'inline-block',
                                    fontSize: 14,
                                    lineHeight: 1,
                                    transition: 'transform .15s',
                                    transform: detailsAuf ? 'rotate(90deg)' : 'none',
                                }}
                            >
                                ▶
                            </Box>
                            {tx('details')}
                        </Box>
                        <Box
                            className="fk-zp-details"
                            sx={{ display: detailsAuf ? 'block' : 'none' }}
                        >
                        {blockKopf(tx('blockRaum'))}
                        <Box className="fk-zp-raum">{props.felder({ id: g.id, name }, 'raum')}</Box>
                        {blockKopf(tx('blockSchutz'))}
                        <Box
                            className="fk-zp-schutz"
                            sx={{ display: 'flex', flexWrap: 'wrap', gap: 2, alignItems: 'flex-start' }}
                        >
                            <Box sx={{ flex: '1 1 320px', minWidth: 0 }}>
                                {props.felder({ id: g.id, name }, 'schutz')}
                            </Box>
                            <Box
                                className="fk-zp-ueberschuss"
                                sx={{ flex: '1 1 320px', minWidth: 0, pt: 1, fontSize: '0.9em' }}
                            >
                                <Box sx={{ color: 'text.secondary', fontSize: 12 }}>{ueTitel}</Box>
                                <Box sx={{ fontWeight: 500 }}>{ueStand}</Box>
                                <Box sx={{ color: 'text.secondary', fontSize: 12 }}>{tx('ueHinweis', ueTitel)}</Box>
                            </Box>
                        </Box>
                        </Box>
                    </>
                ) : null}
                </Box>
            </Box>
        );
    };

    /**
     * Uebersicht ueber alle Anlagen (ab zwei): je Anlage eine Zeile mit Name, Stand des Wochenplans und der
     * geltenden Stufe. Ein Klick springt zur Anlage.
     */
    const uebersicht = (): React.JSX.Element | null => {
        if (!liste || liste.geraete.length < 2) {
            return null;
        }
        return (
            <Box
                component="nav"
                className="fk-zp-uebersicht"
                aria-label={tx('uebersicht', liste.geraete.length)}
                sx={{ border: '1px solid', borderColor: 'divider', borderRadius: '8px', bgcolor: 'background.paper', overflow: 'hidden' }}
            >
                <Box sx={{ px: 1.5, py: 0.75, fontSize: 12, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '.05em', color: 'text.secondary', bgcolor: 'action.hover' }}>
                    {tx('uebersicht', liste.geraete.length)}
                </Box>
                {liste.geraete.map(g => {
                    const nach = new Map(stufenVon(g.id).map(s => [s.id, s]));
                    const name = g.name || g.id;
                    const aktiv = !g.planFehlt && g.planAktiv;
                    const stufe = nach.get(g.stufe);
                    return (
                        <Box
                            key={g.id}
                            component="button"
                            type="button"
                            className="fk-zp-uebersicht-zeile"
                            data-geraet={g.id}
                            title={tx('zuGeraet', name)}
                            onClick={() => {
                                const ziel = [...(rahmen.current?.querySelectorAll('.fk-zp-geraet') || [])].find(
                                    el => el.getAttribute('data-geraet') === g.id,
                                );
                                if (ziel && typeof (ziel as HTMLElement).scrollIntoView === 'function') {
                                    (ziel as HTMLElement).scrollIntoView({ behavior: 'smooth', block: 'start' });
                                }
                            }}
                            sx={{
                                all: 'unset',
                                boxSizing: 'border-box',
                                cursor: 'pointer',
                                display: 'grid',
                                gridTemplateColumns: schmal ? 'minmax(0, 1fr)' : 'minmax(140px, 1.2fr) minmax(140px, 1fr) minmax(160px, 1.4fr) auto',
                                columnGap: 2,
                                rowGap: 0.25,
                                alignItems: 'center',
                                width: '100%',
                                px: 1.5,
                                py: 0.75,
                                borderTop: '1px solid',
                                borderColor: 'divider',
                                fontSize: '0.92em',
                                '&:hover': { bgcolor: 'action.hover' },
                                '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: -2 },
                            }}
                        >
                            <Box sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{name}</Box>
                            <Box sx={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'text.secondary' }}>
                                <Box
                                    component="span"
                                    sx={{
                                        width: 9,
                                        height: 9,
                                        borderRadius: '50%',
                                        flex: '0 0 auto',
                                        bgcolor: aktiv ? 'success.main' : 'transparent',
                                        border: '2px solid',
                                        borderColor: aktiv ? 'success.main' : 'text.disabled',
                                        boxSizing: 'border-box',
                                    }}
                                />
                                {g.planFehlt ? (g.planFehler ? tx('planUngueltig') : tx('keinPlan')) : g.planAktiv ? tx('planAktiv') : tx('planAus')}
                            </Box>
                            <Box sx={{ display: 'flex', alignItems: 'center', gap: '6px', color: 'text.secondary', minWidth: 0 }}>
                                {aktiv && g.stufe ? (
                                    <>
                                        <Box
                                            component="span"
                                            sx={{ width: 12, height: 12, borderRadius: '3px', flex: '0 0 auto', bgcolor: farbeVon(stufe, dunkel) }}
                                        />
                                        <span>{tx('jetztStufe', stufenText(stufe, g.stufe, sprache, g.stufeName))}</span>
                                    </>
                                ) : null}
                            </Box>
                            <Box
                                component="span"
                                aria-hidden="true"
                                sx={{ color: 'primary.main', fontSize: 16, display: schmal ? 'none' : 'block' }}
                            >
                                ↓
                            </Box>
                        </Box>
                    );
                })}
            </Box>
        );
    };

    return (
        <Box
            ref={rahmen}
            className={`fk-zeitplaene${schmal ? ' fk-zp-schmal' : ''}`}
            sx={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 1.5 }}
        >
            <Meldung
                art="info"
                klasse="fk-zp-hinweis"
            >
                {tx('hinweisSofort')}
            </Meldung>

            <Typography
                component="div"
                className="fk-zp-titel"
                sx={{ fontWeight: 600, mt: 0.5 }}
            >
                {tx('geraete')}
            </Typography>

            {!alive || !senden ? (
                <Meldung
                    art="neutral"
                    klasse="fk-zp-instanz-aus"
                >
                    {tx('instanzAus')}
                </Meldung>
            ) : null}
            {alive && senden && ladeFehler ? (
                <Meldung
                    art="fehler"
                    klasse="fk-zp-ladefehler"
                    knopf={{ text: tx('nochmal'), onClick: () => void laden() }}
                >
                    {tx('fehlerLaden', ladeFehler)}
                </Meldung>
            ) : null}
            {alive && senden && !liste && !ladeFehler ? (
                <Box
                    className="fk-zp-laden"
                    sx={{ display: 'flex', alignItems: 'center', gap: 1, color: 'text.secondary', py: 1 }}
                >
                    <CircularProgress size={18} />
                    {tx('laden')}
                </Box>
            ) : null}
            {alive && senden && liste && !liste.geraete.length ? (
                <Meldung
                    art="neutral"
                    klasse="fk-zp-leer"
                >
                    {tx('keineGeraete')}
                </Meldung>
            ) : null}
            {alive && senden && liste ? uebersicht() : null}
            {alive && senden && liste ? liste.geraete.map(geraeteZeile) : null}

            {/* die Vorlage steht unter den Geraeten: zuerst das, was die meisten suchen - den Wochenplan ihrer Anlage */}
            <Box
                className="fk-zp-zeile fk-zp-vorlage"
                sx={zeileSx}
            >
                <Box sx={{ minWidth: 0 }}>
                    <Box
                        className="fk-zp-name"
                        sx={nameSx}
                    >
                        {tx('vorlage')}
                    </Box>
                    <Box
                        className="fk-zp-status"
                        sx={{ mt: 0.5, fontSize: '0.9em', lineHeight: 1.45 }}
                    >
                        <Box sx={{ fontWeight: 600 }}>{vorlagePlan ? tx('vorlageEigen') : tx('vorlageWerk')}</Box>
                        <Box sx={{ color: 'text.secondary' }}>{tx('vorlageText')}</Box>
                    </Box>
                </Box>
                <Wochenvorschau
                    woche={vorlageWoche}
                    stufen={stufenVorlage}
                    dunkel={dunkel}
                    sprache={sprache}
                    name={tx('vorlage')}
                    mitJetzt={false}
                    jetzt={jetzt}
                />
                <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: schmal ? 'stretch' : 'flex-start', gap: 0.75, minWidth: 0 }}>
                    <Tooltip
                        disableInteractive
                        title={!alive || !senden ? tx('instanzAus') : ''}
                    >
                        <Box
                            component="span"
                            sx={{ display: schmal ? 'flex' : 'inline-flex', flexDirection: 'column' }}
                        >
                            <Button
                                className="fk-zp-bearbeiten fk-zp-vorlage-bearbeiten"
                                variant="outlined"
                                color="primary"
                                disabled={!alive || !senden || !!arbeitet[VORLAGE]}
                                onClick={() => void oeffnen({ id: VORLAGE, name: tx('vorlage') })}
                                sx={{ textTransform: 'none', fontWeight: 600 }}
                            >
                                {tx('vorlageBearbeiten')}
                            </Button>
                        </Box>
                    </Tooltip>
                    <Werkzeugleiste
                        art="wochenplan"
                        inhalt={vorlageText}
                        stand={vorlageRoh}
                        onRueckgaengig={vorher => {
                            setFehler(f => ({ ...f, vorlage: '' }));
                            props.onVorlage(typeof vorher === 'string' ? vorher : '');
                        }}
                        onEinfuegen={vorlageEinfuegen}
                        onZuruecksetzen={() => vorlageEinfuegen('')}
                        istVorlage
                        quelle={tx('vorlage')}
                        sprache={sprache}
                    />
                    <Box sx={{ mt: 0.5, fontSize: '0.9em', color: 'text.secondary' }}>{tx('vorlageAendern')}</Box>
                </Box>
                {vorlageEigen && !vorlagePlan ? (
                    <Box sx={{ gridColumn: '1 / -1' }}>
                        <Meldung
                            art="fehler"
                            klasse="fk-zp-fehler"
                        >
                            {tx('vorlageKaputt')}
                        </Meldung>
                    </Box>
                ) : null}
                {fehler.vorlage ? (
                    <Box sx={{ gridColumn: '1 / -1' }}>
                        <Meldung
                            art="fehler"
                            klasse="fk-zp-fehler"
                            knopf={{ text: tx('schliessen'), onClick: () => setFehler(f => ({ ...f, vorlage: '' })) }}
                        >
                            {fehler.vorlage}
                        </Meldung>
                    </Box>
                ) : null}
            </Box>

            {dialog ? (
                <Dialog
                    open
                    fullWidth
                    // die Rueckfrage ist ein Satz - dafuer kein Dialog ueber die ganze Breite
                    maxWidth={dialog.phase === 'frage' ? 'sm' : 'xl'}
                    fullScreen={handy}
                    className="fk-zp-dialog"
                    // der Dialog haengt ausserhalb des Formulars - Schrift des Themas ausdruecklich setzen
                    sx={{ '& .MuiDialog-paper': { fontFamily: theme => theme.typography.fontFamily } }}
                    onClose={(_e, grund) => {
                        // ein Klick neben den Dialog darf die Bearbeitung nicht wegwerfen
                        if (grund !== 'backdropClick' && !dialog.laeuft) {
                            dialogZu();
                        }
                    }}
                >
                    <DialogTitle sx={{ py: 1.5 }}>{tx('dialogTitel', dialog.name)}</DialogTitle>
                    <DialogContent
                        dividers
                        sx={{ px: handy ? 1 : 2, py: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}
                    >
                        {dialog.phase === 'bearbeiten' ? (
                            <Box
                                component="iframe"
                                className="fk-zp-editor"
                                title={tx('dialogTitel', dialog.name)}
                                src={dialog.url}
                                sx={{
                                    display: 'block',
                                    width: '100%',
                                    border: 0,
                                    flex: handy ? '1 1 auto' : '0 0 auto',
                                    height: handy ? 'auto' : 'min(585px, calc(100vh - 246px))',
                                    minHeight: 320,
                                }}
                            />
                        ) : (
                            <Box
                                className="fk-zp-frage"
                                sx={{ p: 3, fontSize: '1.05em', lineHeight: 1.5 }}
                            >
                                {tx('einschaltenFrage', dialog.name)}
                            </Box>
                        )}
                        {dialog.fehler ? (
                            <Box sx={{ p: 1.5 }}>
                                <Meldung
                                    art="fehler"
                                    klasse="fk-zp-dialogfehler"
                                >
                                    {dialog.fehler}
                                </Meldung>
                            </Box>
                        ) : null}
                    </DialogContent>
                    <DialogActions sx={{ flexWrap: 'wrap', gap: 1, px: 2, py: 1.25 }}>
                        {dialog.phase === 'bearbeiten' ? (
                            <>
                                <Box sx={{ flex: '1 1 200px', fontSize: '0.85em', color: 'text.secondary' }}>
                                    {dialog.id === VORLAGE ? tx('dialogHinweisVorlage') : tx('dialogHinweis')}
                                </Box>
                                <Button
                                    className="fk-zp-verwerfen"
                                    variant="outlined"
                                    disabled={dialog.laeuft}
                                    onClick={dialogZu}
                                    sx={{ textTransform: 'none' }}
                                >
                                    {tx('verwerfen')}
                                </Button>
                                <Button
                                    className="fk-zp-uebernehmen"
                                    variant="contained"
                                    color="primary"
                                    disabled={dialog.laeuft}
                                    onClick={() => void uebernehmen()}
                                    sx={{ textTransform: 'none', fontWeight: 600 }}
                                >
                                    {tx('uebernehmen')}
                                </Button>
                            </>
                        ) : (
                            <>
                                <Button
                                    className="fk-zp-nur-speichern"
                                    variant="outlined"
                                    disabled={dialog.laeuft}
                                    onClick={dialogZu}
                                    sx={{ textTransform: 'none' }}
                                >
                                    {tx('nurSpeichern')}
                                </Button>
                                <Button
                                    className="fk-zp-einschalten"
                                    variant="contained"
                                    color="primary"
                                    disabled={dialog.laeuft}
                                    onClick={() => void einschalten()}
                                    sx={{ textTransform: 'none', fontWeight: 600 }}
                                >
                                    {tx('einschalten')}
                                </Button>
                            </>
                        )}
                    </DialogActions>
                </Dialog>
            ) : null}
        </Box>
    );
}

/** sendTo mit Zeitgrenze; {error} und ausbleibende Antworten werden zu einem Fehler mit Klartext. */
function useSenden(props: ConfigGenericProps, sprache: string): Senden | null {
    const socket = props.oContext?.socket;
    const ziel = `${props.oContext?.adapterName}.${props.oContext?.instance}`;
    return useMemo(() => {
        if (!socket || typeof socket.sendTo !== 'function') {
            return null;
        }
        return (befehl: string, nachricht: Record<string, unknown>): Promise<any> =>
            new Promise((fertig, abgelehnt) => {
                const uhr = setTimeout(() => abgelehnt(new Error(uebersetzt(sprache, 'keineAntwort'))), ANTWORT_MS);
                Promise.resolve(socket.sendTo(ziel, befehl, nachricht))
                    .then((antwort: any) => {
                        clearTimeout(uhr);
                        if (antwort && typeof antwort === 'object' && antwort.error) {
                            abgelehnt(new Error(String(antwort.error)));
                        } else if (antwort === null || antwort === undefined) {
                            abgelehnt(new Error(uebersetzt(sprache, 'keineAntwort')));
                        } else {
                            fertig(antwort);
                        }
                    })
                    .catch((e: unknown) => {
                        clearTimeout(uhr);
                        abgelehnt(e instanceof Error ? e : new Error(String(e)));
                    });
            });
    }, [socket, ziel, sprache]);
}

function ZeitplaeneFeld(
    props: ConfigGenericProps & {
        onVorlage: (text: string) => void;
        onGeraetStufen: (geraet: { id: string; name: string }, stufen: Record<string, unknown>[], ersatz?: Record<string, string>) => void;
        onStufenFehler: (id: string, meldung: string) => void;
        felder?: FelderZeichnen;
    },
): React.JSX.Element {
    const roh = I18n.getLanguage();
    const sprache = TEXTE[roh] ? roh : 'en';
    const senden = useSenden(props, sprache);
    const thema = props.oContext?.theme?.palette?.mode || props.oContext?.themeType;
    const palette = props.oContext?.theme?.palette;
    return (
        <ZeitplaeneAnsicht
            vorlage={ConfigGeneric.getValue(props.data, props.attr as string)}
            stufenFormular={(props.data as Record<string, unknown>)?.regelStufen}
            geraeteFormular={(props.data as Record<string, unknown>)?.regelGeraete}
            onVorlage={props.onVorlage}
            onGeraetStufen={props.onGeraetStufen}
            onStufenFehler={props.onStufenFehler}
            felder={props.felder}
            ueberschuss={{
                aktiv: (props.data as Record<string, unknown>)?.regelUeberschussAktiv === true,
                betrieb: String((props.data as Record<string, unknown>)?.regelUeberschussBetrieb || 'zusatz'),
            }}
            farben={{
                flaeche: palette?.background?.paper || '#fff',
                fokus: palette?.primary?.main || '#3399cc',
                fehler: palette?.error?.main || '#d9534f',
            }}
            alive={!!props.alive}
            senden={senden}
            dunkel={thema === 'dark'}
            sprache={sprache}
        />
    );
}

/** jsonConfig-Komponente "Zeitplaene" (attr = regelPlanVorlage) */
export class Zeitplaene extends ConfigGeneric<ConfigGenericProps, ConfigGenericState> {
    /** schreibt die Vorlage ins Formular - gilt mit "Speichern" der Instanz */
    onVorlage = (text: string): void => {
        if (this.props.attr) {
            void this.onChange(this.props.attr, text);
        }
    };

    /**
     * Schreibt die eigenen Temperaturstufen einer Anlage in ihre Zeile der Geraeteliste (`regelGeraete`, gilt
     * mit "Speichern" der Instanz). Hat die Anlage noch keine Zeile, entsteht eine mit den Vorgaben der
     * Gerätekarte (`custom.neueZeile` im Schema) - eine Anlage ohne Zeile verhaelt sich genau so. Eine leere
     * Liste heisst "es gilt wieder die Vorlage"; die Zeile bleibt stehen.
     */
    onGeraetStufen = (geraet: { id: string; name: string }, stufen: Record<string, unknown>[], ersatz?: Record<string, string>): void => {
        const data = (this.props.data || {}) as Record<string, unknown>;
        const zeilen = (
            Array.isArray(data.regelGeraete) ? (JSON.parse(JSON.stringify(data.regelGeraete)) as unknown[]) : []
        ) as (Record<string, unknown> | null)[];
        const text = (v: unknown): string => String(v ?? '').trim();
        const nr = zeilen.findIndex(z => !!z && !!text(z.geraet) && (text(z.geraet) === geraet.id || text(z.geraet) === geraet.name));
        const roh = (this.props.schema || {}) as unknown as Record<string, unknown>;
        const eigen = (roh.custom || {}) as Record<string, unknown>;
        const neu = eigen.neueZeile && typeof eigen.neueZeile === 'object' ? (eigen.neueZeile as Record<string, unknown>) : {};
        if (nr >= 0) {
            const zeile: Record<string, unknown> = { ...(zeilen[nr] as Record<string, unknown>), stufen };
            // Ersatz fuer Stufen, die der Wochenplan der Anlage noch benutzt (Rueckfrage beim Zuruecksetzen): der
            // Adapter schreibt den Plan damit um, sobald gespeichert ist. Mit eigenen Stufen ist er hinfaellig.
            delete zeile.stufenErsatz;
            if (!stufen.length && ersatz && Object.keys(ersatz).length) {
                zeile.stufenErsatz = ersatz;
            }
            // Zeile, die erst hier (ungespeichert) fuer die Stufen entstanden ist und sonst nur die Vorgaben traegt:
            // mit "Auf die Vorlage zuruecksetzen" verschwindet sie wieder - das Formular ist dann wie vorher
            const gespeichert = (this.props.originalData || {}) as Record<string, unknown>;
            const warDa = (Array.isArray(gespeichert.regelGeraete) ? (gespeichert.regelGeraete as unknown[]) : []).some(
                z => !!z && text((z as Record<string, unknown>).geraet) === text(zeile.geraet),
            );
            const rest = Object.fromEntries(Object.entries(zeile).filter(([feld]) => feld !== 'stufen'));
            const nurVorgaben = JSON.stringify(Object.entries(rest).sort()) === JSON.stringify(Object.entries({ ...neu, geraet: zeile.geraet }).sort());
            if (!stufen.length && !warDa && nurVorgaben) {
                zeilen.splice(nr, 1);
            } else {
                zeilen[nr] = zeile;
            }
        } else if (stufen.length) {
            zeilen.push({ ...JSON.parse(JSON.stringify(neu)), geraet: geraet.name || geraet.id, stufen });
        } else {
            return;
        }
        void this.onChange('regelGeraete', zeilen);
    };

    /** ungueltige Stufenliste einer Anlage: ein gemeinsamer Fehler am Formular - der Admin sperrt dann "Speichern" */
    stufenFehler: Record<string, string> = {};
    gemeldet = '';
    onStufenFehler = (id: string, meldung: string): void => {
        if (meldung) {
            this.stufenFehler[id] = meldung;
        } else {
            delete this.stufenFehler[id];
        }
        const erste = Object.values(this.stufenFehler)[0] || '';
        if (erste !== this.gemeldet) {
            this.gemeldet = erste;
            this.onError('_stufenJeAnlage', erste || undefined);
        }
    };

    componentWillUnmount(): void {
        if (this.gemeldet) {
            this.gemeldet = '';
            this.onError('_stufenJeAnlage', undefined);
        }
        super.componentWillUnmount?.();
    }

    /** Zeile der Anlage in `regelGeraete` (ID oder Name) - oder -1 */
    zeileNr(zeilen: unknown[], geraet: { id: string; name: string }): number {
        const text = (v: unknown): string => String(v ?? '').trim();
        return zeilen.findIndex(
            z =>
                !!z &&
                typeof z === 'object' &&
                !!text((z as Record<string, unknown>).geraet) &&
                [geraet.id, geraet.name].includes(text((z as Record<string, unknown>).geraet)),
        );
    }

    /**
     * Ein Feld der Geraetezeile aendern (Raumsensor, Frostschutz). Gilt mit "Speichern" der Instanz. Hat die Anlage
     * noch keine Zeile, entsteht eine mit den Vorgaben der Gerätekarte (`custom.neueZeile`) - wie bei den Stufen.
     */
    feldSetzen = (geraet: { id: string; name: string }, attr: string, wert: unknown): void => {
        const data = (this.props.data || {}) as Record<string, unknown>;
        const zeilen = (
            Array.isArray(data.regelGeraete) ? JSON.parse(JSON.stringify(data.regelGeraete)) : []
        ) as Record<string, unknown>[];
        const nr = this.zeileNr(zeilen, geraet);
        if (nr >= 0) {
            zeilen[nr] = { ...zeilen[nr], [attr]: wert };
        } else {
            zeilen.push({
                ...JSON.parse(JSON.stringify(this.neueZeile())),
                geraet: geraet.name || geraet.id,
                [attr]: wert,
            });
        }
        void this.onChange('regelGeraete', zeilen);
    };

    neueZeile(): Record<string, unknown> {
        const eigen = ((this.props.schema || {}) as unknown as Record<string, any>).custom || {};
        return eigen.neueZeile && typeof eigen.neueZeile === 'object'
            ? (eigen.neueZeile as Record<string, unknown>)
            : {};
    }

    /** Raumsensor bzw. Schutz einer Anlage: die Felder zeichnet der Admin selbst (ConfigPanel, wie auf der Gerätekarte) */
    felder: FelderZeichnen = (geraet, art) => {
        const eigen = ((this.props.schema || {}) as unknown as Record<string, any>).custom || {};
        const liste = (
            Array.isArray(art === 'raum' ? eigen.raumFelder : eigen.schutzFelder)
                ? art === 'raum'
                    ? eigen.raumFelder
                    : eigen.schutzFelder
                : []
        ) as Record<string, unknown>[];
        if (!liste.length) {
            return null;
        }
        const data = (this.props.data || {}) as Record<string, unknown>;
        const zeilen = (Array.isArray(data.regelGeraete) ? data.regelGeraete : []) as Record<string, unknown>[];
        const nr = this.zeileNr(zeilen, geraet);
        const zeile = nr >= 0 ? zeilen[nr] : { ...this.neueZeile(), geraet: geraet.name || geraet.id };
        const schema = {
            type: 'panel',
            items: Object.fromEntries(liste.filter(f => typeof f.attr === 'string').map(f => [f.attr as string, f])),
            style: { marginLeft: '-8px', marginTop: '2px', marginBottom: '2px' },
        };
        const Panel = ConfigPanel as unknown as React.ComponentType<Record<string, unknown>>;
        return (
            <Panel
                key={`${geraet.id}-${art}`}
                oContext={this.props.oContext}
                index={nr >= 0 ? nr : 9000}
                arrayIndex={nr >= 0 ? nr : 0}
                changed={this.props.changed}
                expertMode={this.props.expertMode}
                globalData={this.props.data}
                common={this.props.common}
                alive={this.props.alive}
                themeName={this.props.themeName}
                data={zeile}
                custom
                schema={schema}
                originalData={this.props.originalData}
                onChange={(attr: unknown, wert: unknown) => {
                    if (typeof attr === 'string' && attr) {
                        this.feldSetzen(geraet, attr, wert);
                    }
                }}
                onError={(attr: string | undefined, fehler?: string) => {
                    if (attr) {
                        this.onError(`_zp_${geraet.id}_${attr}`, fehler || undefined);
                    }
                }}
                onHiddenChanged={this.props.onHiddenChanged}
                table={this.props.table}
                customComponents={this.props.customComponents}
            />
        );
    };

    renderItem(): React.JSX.Element {
        return (
            <ZeitplaeneFeld
                {...this.props}
                onVorlage={this.onVorlage}
                onGeraetStufen={this.onGeraetStufen}
                onStufenFehler={this.onStufenFehler}
                felder={this.felder}
            />
        );
    }
}

export default Zeitplaene;
