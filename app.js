const { useState, useEffect, useMemo, useRef, useCallback } = React;
const CSV_APP_VERSION = '7.4';
// V7.1 sécurité calendrier : données saisies à ne jamais écraser.
// Fonction pure, également utilisée pour les changements de poules.
function csvMatchHasProtectedData(m) {
    if (!m || typeof m !== 'object') return false;
    const entered = x => x !== null && x !== undefined && x !== '';
    return m.status === 'finished' || m.status === 'live' ||
        m.status === 'in_progress' || m.status === 'in-progress' ||
        entered(m.score1) || entered(m.score2) ||
        entered(m.pens1) || entered(m.pens2) ||
        (Array.isArray(m.events) && m.events.length > 0) ||
        (typeof m.mvp === 'string' && m.mvp.trim().length > 0) ||
        entered(m.mvpTeamId);
}

// Empêche de supprimer une équipe encore référencée dans une rencontre.
function csvMatchReferencesTeam(m, teamId) {
    if (!m || !teamId) return false;
    return m.team1Id === teamId || m.team2Id === teamId ||
        m.winnerId === teamId || m.winnerTeamId === teamId ||
        m.loserId === teamId || m.loserTeamId === teamId;
}

// Confirmation renforcée pour toute remise à zéro potentiellement destructive.
// Le code demandé évite un clic accidentel, mais ne remplace PAS une sauvegarde.
function csvConfirmDestructiveReset(kind, protectedCount) {
    const isWhole = kind === 'whole';
    const description = isWhole
        ? 'TOUT le tournoi (équipes, matchs, résultats, buteurs et MVP)'
        : 'le calendrier (matchs, résultats, buteurs et MVP)';
    const warning = `ATTENTION : tu vas effacer ${description}.` +
        (protectedCount > 0 ? `\n${protectedCount} match(s) contiennent déjà des données.` : '') +
        '\nCette action ne peut pas être annulée sans une sauvegarde antérieure.';
    if (!window.confirm(warning)) return false;
    if (!isWhole && protectedCount === 0) return true;
    const answer = window.prompt('Pour confirmer la suppression, écris exactement EFFACER :', '');
    return answer === 'EFFACER';
}

// Each installable home-screen app has an explicit entry-point.
// Modes configure navigation ONLY: Firebase rules, not this constant, protect writes.
const CSV_HOME_MODE = window.CSV_LAUNCH_MODE === 'organizer' ? 'organizer'
    : window.CSV_LAUNCH_MODE === 'spectator' ? 'spectator' : 'general';
// L'UID autorisé est injecté LOCALEMENT depuis les règles sauvegardées.
// Il n'est pas un mot de passe : seule la règle Firebase côté serveur
// détermine les droits réels d'écriture.
const CSV_APPROVED_ORGANIZER_UID = 'ewjuchE1caWjm9SVWesg3JIkgQ02';
// CSV_V72_MULTI_ORGANISATEURS : cache volatile, contrôle serveur Firestore obligatoire.
const csvAuthorizedOrganizerUIDs = new Set();
function csvIsOwner(user) {
    return user?.uid === CSV_APPROVED_ORGANIZER_UID && user.emailVerified === true && !user.isAnonymous;
}
function csvHasOwnerSession() {
    return typeof firebase !== 'undefined' && firebase.apps.length > 0 &&
        csvIsOwner(firebase.auth().currentUser);
}
function csvIsApprovedOrganizer(user) {
    return Boolean(user && !user.isAnonymous && user.emailVerified === true &&
        typeof user.uid === 'string' && (user.uid === CSV_APPROVED_ORGANIZER_UID ||
        csvAuthorizedOrganizerUIDs.has(user.uid)));
}
async function csvCheckOrganizerAccess(user) {
    if (!user || user.isAnonymous || user.emailVerified !== true) return false;
    if (user.uid === CSV_APPROVED_ORGANIZER_UID) return true;
    csvAuthorizedOrganizerUIDs.delete(user.uid);
    try {
        const snap = await firebase.firestore().collection('organizers').doc(user.uid).get({source: 'server'});
        const d = snap.exists ? snap.data() : null;
        const authorized = Boolean(d && d.active === true && d.role === 'editor' &&
            d.email === user.email && firebase.auth().currentUser === user);
        if (authorized) csvAuthorizedOrganizerUIDs.add(user.uid);
        return authorized;
    } catch (err) {
        console.warn('Contrôle serveur des droits organisateur indisponible', err.code || err.message);
        return false; // jamais de nouveaux droits hors connexion
    }
}
const CSV_BACKUP_FORMAT = 'tournoi-csv-backup';
const CSV_BACKUP_VERSION = 1;
// Ancien PIN supprimé des nouvelles écritures et sauvegardes.
// Une migration contrôlée sera nécessaire pour les documents Firestore EXISTANTS.
const csvCleanPublicConfig = input => {
    const copy = { ...(input && typeof input === 'object' && !Array.isArray(input) ? input : {}) };
    delete copy.adminPin;
    return copy;
};
// Protection des données importées : aucun script et aucune opération Firebase
// ne sont déclenchés pendant la lecture ou la validation d'un fichier.
function verifyCsvBackup(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
        raw.format !== CSV_BACKUP_FORMAT || raw.version !== CSV_BACKUP_VERSION)
        throw new Error('Ce fichier n’est pas une sauvegarde Tournoi CSV reconnue.');
    if (!Array.isArray(raw.catalog) || !raw.catalog.length || raw.catalog.length > 350 ||
        !Array.isArray(raw.fields) || !raw.fields.length || !raw.records ||
        typeof raw.records !== 'object' || Array.isArray(raw.records))
        throw new Error('La sauvegarde est incomplète (catégories, terrains ou données).');
    const ids = new Set();
    const cleaned = raw.catalog.map(e => {
        if (!e || typeof e !== 'object' || typeof e.id !== 'string' ||
            !/^[a-zA-Z0-9_-]{1,100}$/.test(e.id) || ids.has(e.id) ||
            typeof e.category !== 'string' || typeof e.title !== 'string' ||
            typeof e.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(e.date) ||
            !Number.isFinite(Date.parse(e.date + 'T12:00:00')))
            throw new Error('Une catégorie de la sauvegarde est invalide ou en double.');
        ids.add(e.id);
        return { id: e.id, category: e.category.slice(0, 60), title: e.title.slice(0, 120), date: e.date, published: e.published !== false };
    });
    if (!ids.has('principal'))
        throw new Error('Le tournoi Principal est absent de cette sauvegarde.');
    if (raw.fields.length > 100 || raw.fields.some(f => !f || typeof f.id !== 'string' ||
        typeof f.name !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(f.id)))
        throw new Error('La liste des terrains est invalide.');
    const restored = Object.create(null);
    for (const event of cleaned) {
        if (!Object.prototype.hasOwnProperty.call(raw.records, event.id))
            throw new Error('Données manquantes pour « ' + event.category + ' ».');
        const data = raw.records[event.id];
        if (!data || typeof data !== 'object' || !data.config ||
            typeof data.config !== 'object' || Array.isArray(data.config) ||
            !Array.isArray(data.teams) || !Array.isArray(data.matches) ||
            data.teams.length > 5000 || data.matches.length > 20000)
            throw new Error('Données incorrectes pour « ' + event.category + ' ».');
        restored[event.id] = { config: csvCleanPublicConfig(data.config), teams: data.teams, matches: data.matches,
            auditLog: Array.isArray(data.auditLog) ? data.auditLog.slice(-150) : [] };
    }
    return { format: CSV_BACKUP_FORMAT, version: CSV_BACKUP_VERSION,
        exportedAt: typeof raw.exportedAt === 'string' ? raw.exportedAt : '',
        // Les anciens exports ne contiennent pas l'état de publication.
        legacyPublication: raw.catalog.some(e => typeof e.published !== 'boolean'),
        catalog: cleaned, fields: raw.fields, records: restored };
}
const OFFICIAL_PUBLIC_URL = 'https://csvfoot.github.io/tournoi-csv/';
const TEAM_COLORS = [
    '#DC2626', '#EAB308', '#991B1B', '#F59E0B',
    '#B91C1C', '#FBBF24', '#7F1D1D', '#3B82F6',
    '#10B981', '#059669', '#06B6D4', '#2563EB',
    '#6366F1', '#8B5CF6', '#D946EF', '#EC4899',
    '#14B8A6', '#64748B'
];
const DEFAULT_FIELDS = [
    { id: 'f1', name: 'Terrain Honneur (Pelouse)' },
    { id: 'f2', name: 'Terrain Annexe (Synthétique)' }
];
const DEMO_TEAMS = [
    { id: 't1', name: 'CS La Verpillière (1)', color: '#DC2626', players: ['Enzo R.', 'Lucas M.', 'Alexandre G.', 'Sofiane B.'] },
    { id: 't2', name: 'CS La Verpillière (2)', color: '#EAB308', players: ['Hugo L.', 'Kylian V.', 'Antoine P.', 'Marc T.'] },
    { id: 't3', name: 'Olympique Nord Isère', color: '#B91C1C', players: ['Romain F.', 'Youssef H.', 'Clément M.', 'Maxime B.'] },
    { id: 't4', name: 'FC Vallée du Guiers', color: '#F59E0B', players: ['Karim Z.', 'Benoît R.', 'David S.', 'Thomas N.'] },
    { id: 't5', name: 'AS Saint-Quentin', color: '#991B1B', players: ['Gabriel K.', 'Paul E.', 'Julien D.', 'Florian C.'] },
    { id: 't6', name: 'Bourgoin Jallieu FC', color: '#FBBF24', players: ['Adrien B.', 'Loïc V.', 'Quentin R.', 'Samir A.'] },
    { id: 't7', name: 'FC L\'Isle d\'Abeau', color: '#7F1D1D', players: ['Nicolas M.', 'Mathieu J.', 'Sébastien L.', 'Dylan P.'] },
    { id: 't8', name: 'US Villefontaine', color: '#3B82F6', players: ['Valentin B.', 'Théo C.', 'Arthur G.', 'Pierre F.'] }
];
// V7.4 — Logos personnalisés de clubs. Refuser les URL dangereuses et limiter le poids.
function csvSafeLogoUrl(src) {
    if (typeof src !== 'string' || src.length > 24000) return '';
    if (/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/i.test(src)) return src;
    try { const u = new URL(src); return u.protocol === 'https:' ? u.href : ''; }
    catch (e) { return ''; }
}
function CsvTeamLogo({ team, size = 32 }) {
    const src = csvSafeLogoUrl(team?.logoUrl);
    const [failedUrl, setFailedUrl] = useState(null);
    return src && failedUrl !== src ? React.createElement('img', {
        src, alt: 'Logo ' + (team.name || 'club'), loading: 'lazy', referrerPolicy: 'no-referrer',
        onError: () => setFailedUrl(src),
        style: { width: size, height: size, flexShrink: 0, objectFit: 'contain', borderRadius: 8, backgroundColor: '#fff' }
    }) : React.createElement('span', {
        'aria-hidden': true, style: { width: size, height: size, flexShrink: 0, display: 'inline-flex', alignItems: 'center',
            justifyContent: 'center', borderRadius: 8, fontWeight: 800, color: '#180606',
            fontSize: Math.max(10, size * .3), background: team?.color || '#eab308' }
    }, String(team?.name || '?').slice(0, 2).toUpperCase());
}
async function csvEncodeLogo(file) {
    if (file.size > 15000000) throw new Error('Choisis une image de moins de 15 Mo.');
    const objectUrl = URL.createObjectURL(file);
    try {
        const img = new Image();
        img.src = objectUrl;
        await img.decode();
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        // Garder les logos dans la limite de taille du document Firestore.
        for (const maxSize of [320, 224, 144, 96]) {
            const ratio = Math.min(1, maxSize / Math.max(img.naturalWidth, img.naturalHeight));
            canvas.width = Math.max(1, Math.round(img.naturalWidth * ratio));
            canvas.height = Math.max(1, Math.round(img.naturalHeight * ratio));
            context.drawImage(img, 0, 0, canvas.width, canvas.height);
            const png = canvas.toDataURL('image/png');
            if (png.length <= 11000 && csvSafeLogoUrl(png)) return png;
            const webp = canvas.toDataURL('image/webp', .75);
            if (webp.startsWith('data:image/webp;') && webp.length <= 11000 && csvSafeLogoUrl(webp)) return webp;
        }
        throw new Error('Image trop détaillée. Essaie avec un logo plus simple.');
    } catch (error) {
        if (error.name === 'EncodingError') throw new Error('Image illisible. Essaie un fichier PNG, JPEG ou WebP.');
        throw error;
    } finally {
        URL.revokeObjectURL(objectUrl);
    }
}
function CsvLogoPicker({ value, label, onChange, onError, onBusy, disabled = false }) {
    const [busy, setBusy] = useState(false);
    const change = async update => {
        setBusy(true);
        onBusy?.(1);
        try { await onChange(await update()); }
        catch (error) { onError(error.message || 'Import du logo impossible.'); }
        finally { setBusy(false); onBusy?.(-1); }
    };
    return React.createElement('div', { className: 'csv-logo-picker' },
        React.createElement('label', { className: 'csv-logo-action csv-logo-primary' },
            busy ? 'Chargement…' : value ? 'Remplacer le logo' : 'Choisir une image',
            React.createElement('input', {
                type: 'file', accept: 'image/*', className: 'sr-only', disabled: disabled || busy,
                'aria-label': 'Choisir une image — ' + label,
                onChange: event => {
                    const file = event.target.files?.[0];
                    event.target.value = '';
                    if (file) change(() => csvEncodeLogo(file));
                }
            })),
        React.createElement('button', { type: 'button', className: 'csv-logo-action', disabled: disabled || busy,
            onClick: () => {
                const url = window.prompt('Lien HTTPS de l’image', value?.startsWith('https:') ? value : '');
                if (!url?.trim()) return;
                const valid = csvSafeLogoUrl(url.trim());
                if (!valid.startsWith('https:')) { onError('Saisis un lien HTTPS vers une image.'); return; }
                change(() => valid);
            }
        }, 'Lien HTTPS'),
        value && React.createElement('button', { type: 'button', className: 'csv-logo-action',
            disabled: disabled || busy, onClick: () => change(() => '')
        }, 'Retirer le logo'));
}
function CsvPartnersEditor({ sponsors, onSave, onError }) {
    const saved = JSON.stringify(Array.isArray(sponsors) ? sponsors : []);
    const nextKey = useRef(0);
    const [rows, setRows] = useState([]);
    const [uploads, setUploads] = useState(0);
    const [saving, setSaving] = useState(false);
    useEffect(() => {
        setRows(JSON.parse(saved).filter(partner => partner?.name).map(partner => ({
            ...partner, key: nextKey.current++
        })));
    }, [saved]);
    const update = (key, field, value) => {
        setRows(current => current.map(row => row.key === key ? { ...row, [field]: value } : row));
    };
    const save = async event => {
        event.preventDefault();
        if (saving || uploads) return;
        setSaving(true);
        try { await onSave(rows); }
        finally { setSaving(false); }
    };
    return React.createElement('form', { className: 'csv-partner-editor', onSubmit: save },
        rows.map((row, index) => React.createElement('fieldset', { className: 'csv-partner-edit-card', key: row.key, disabled: saving },
            React.createElement(CsvTeamLogo, { team: { name: row.name || 'Partenaire', logoUrl: row.logoUrl }, size: 64 }),
            React.createElement('label', null, 'Nom du partenaire',
                React.createElement('input', { type: 'text', required: true, maxLength: 80, value: row.name,
                    onChange: event => update(row.key, 'name', event.target.value) })),
            React.createElement(CsvLogoPicker, { value: row.logoUrl, label: row.name || 'Partenaire ' + (index + 1),
                onChange: value => update(row.key, 'logoUrl', value), onError,
                onBusy: delta => setUploads(current => current + delta) }),
            React.createElement('label', null, 'Site web (facultatif)',
                React.createElement('input', { type: 'url', maxLength: 250, value: row.url || '',
                    onChange: event => update(row.key, 'url', event.target.value) })),
            React.createElement('button', { className: 'csv-logo-action', type: 'button',
                onClick: () => setRows(current => current.filter(other => other.key !== row.key))
            }, 'Supprimer ce partenaire'))),
        React.createElement('div', { className: 'csv-logo-picker' },
            React.createElement('button', { className: 'csv-logo-action', type: 'button', disabled: saving || rows.length >= 20,
                onClick: () => {
                    const key = nextKey.current++;
                    setRows(current => [...current, { key, name: '', logoUrl: '', url: '' }]);
                }
            }, '+ Ajouter un partenaire'),
            React.createElement('button', { className: 'csv-logo-action csv-logo-primary', type: 'submit',
                disabled: saving || Boolean(uploads) }, saving ? 'Enregistrement…' : 'Enregistrer les partenaires')));
}
// Blason officiel fourni par le club (intégré au HTML pour éviter les chemins cassés).
function ClubLogo({ className = "w-11 h-11" }) {
    return (React.createElement("img", { src: "data:image/jpeg;base64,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", alt: "Blason officiel du CS La Verpilli\u00E8re", className: `${className} flex-shrink-0 rounded-full object-cover drop-shadow-[0_4px_10px_rgba(234,179,8,0.45)]` }));
}
// Planification des poules : 8 à 32 équipes, uniquement 4 ou 5 par poule.
const getPoolSizes = (n) => {
    if (n < 8 || n > 32 || n % 2 !== 0)
        return null;
    const count = Math.floor(n / 4);
    if (n > 5 * count)
        return null;
    return Array.from({ length: count }, (_, i) => 4 + (i < n - 4 * count ? 1 : 0));
};
// Mode volontaire : deux poules équilibrées d'au moins 6 équipes.
// Le mode 4/5 reste le comportement normal des tournois existants.
const configuredPoolSizes = (n, config = {}) => {
    if (config.poolMode === 'two_large') {
        if (n < 12 || n > 32 || n % 2 !== 0)
            return null;
        return [n / 2, n / 2];
    }
    return getPoolSizes(n);
};
const alphabetPoolName = i => `Poule ${String.fromCharCode(65 + i)}`;
// Le classement utilise l'affectation ACTUELLE des équipes, mais conserve
// leurs résultats passés, même si les rencontres furent jouées dans une autre poule.
// Chaque rencontre est comptée une seule fois PAR équipe : aucun doublon.
const standingsFor = (teamList, fixtureList, group, rules) => {
    const members = teamList.filter(t => (t.group || 'Poule A') === group);
    const rows = {};
    members.forEach(t => {
        rows[t.id] = { team: t, played: 0, won: 0, drawn: 0, lost: 0, gf: 0, ga: 0, gd: 0, points: 0, form: [] };
    });
    fixtureList.forEach(m => {
        var _a;
        // Les phases finales et les matchs de classement ne comptent pas en poule.
        if (!((_a = m.stage) === null || _a === void 0 ? void 0 : _a.startsWith('Journée')) || m.status !== 'finished' ||
            m.score1 == null || m.score2 == null)
            return;
        const x = Number(m.score1), y = Number(m.score2);
        if (!Number.isFinite(x) || !Number.isFinite(y))
            return;
        const update = (teamId, scored, conceded) => {
            var _a, _b, _c;
            const r = rows[teamId];
            if (!r)
                return;
            r.played++;
            r.gf += scored;
            r.ga += conceded;
            if (scored > conceded) {
                r.won++;
                r.points += Number((_a = rules.pointsWin) !== null && _a !== void 0 ? _a : 3);
                r.form.push('W');
            }
            else if (scored < conceded) {
                r.lost++;
                r.points += Number((_b = rules.pointsLoss) !== null && _b !== void 0 ? _b : 0);
                r.form.push('L');
            }
            else {
                r.drawn++;
                r.points += Number((_c = rules.pointsDraw) !== null && _c !== void 0 ? _c : 1);
                r.form.push('D');
            }
        };
        update(m.team1Id, x, y);
        update(m.team2Id, y, x);
    });
    return Object.values(rows).map(r => ({ ...r, gd: r.gf - r.ga }))
        .sort((a, b) => b.points - a.points || b.gd - a.gd || b.gf - a.gf || a.team.name.localeCompare(b.team.name, 'fr'));
};
// Résultat d'une rencontre avec prise en compte des tirs au but.
const resultOf = m => {
    if (!m || m.status !== 'finished' || !m.team1Id || !m.team2Id ||
        m.score1 == null || m.score2 == null)
        return null;
    const a = Number(m.score1), b = Number(m.score2);
    if (!Number.isFinite(a) || !Number.isFinite(b))
        return null;
    if (a > b)
        return { winner: m.team1Id, loser: m.team2Id };
    if (b > a)
        return { winner: m.team2Id, loser: m.team1Id };
    if (m.pens1 != null && m.pens2 != null && Number(m.pens1) !== Number(m.pens2))
        return Number(m.pens1) > Number(m.pens2)
            ? { winner: m.team1Id, loser: m.team2Id }
            : { winner: m.team2Id, loser: m.team1Id };
    return null;
};
const buildFinalStandings = (teamList, fixtureList, groupNames, rules) => {
    const groups = groupNames.map(g => standingsFor(teamList, fixtureList, g, rules));
    const byId = {};
    groups.forEach((standings, gi) => standings.forEach((s, i) => {
        byId[s.team.id] = { ...s, group: groupNames[gi], groupPosition: i + 1,
            level: 0, exact: null, description: 'Classement de poule' };
    }));
    const knockout = fixtureList.filter(m => m.group === 'Phase Finale Principale');
    const classification = fixtureList.filter(m => ['Tournoi Classement', 'Tournoi Consolante'].includes(m.group));
    const hasPlayoffs = knockout.length > 0;
    if (hasPlayoffs) {
        // Niveau de progression (utile tant que le tournoi n'est pas terminé).
        knockout.forEach(m => {
            var _a, _b, _c, _d;
            const rank = ((_a = m.stage) === null || _a === void 0 ? void 0 : _a.includes('Grande Finale')) ? 5
                : ((_b = m.stage) === null || _b === void 0 ? void 0 : _b.includes('Demi-Finale')) ? 4
                    : ((_c = m.stage) === null || _c === void 0 ? void 0 : _c.includes('Quart')) ? 3
                        : ((_d = m.stage) === null || _d === void 0 ? void 0 : _d.includes('Huitième')) ? 2 : 1;
            [m.team1Id, m.team2Id].forEach(id => { if (byId[id])
                byId[id].level = Math.max(byId[id].level, rank); });
        });
        const final = knockout.find(m => m.id === 'ko-final' || m.stage === 'Grande Finale');
        const fg = resultOf(final);
        if (fg) {
            if (byId[fg.winner]) {
                byId[fg.winner].exact = 1;
                byId[fg.winner].description = 'Champion';
            }
            if (byId[fg.loser]) {
                byId[fg.loser].exact = 2;
                byId[fg.loser].description = 'Finaliste';
            }
        }
        const bronze = knockout.find(m => { var _a; return m.id === 'ko-bronze' || ((_a = m.stage) === null || _a === void 0 ? void 0 : _a.includes('3ème / 4ème')); });
        const bg = resultOf(bronze);
        if (bg) {
            if (byId[bg.winner]) {
                byId[bg.winner].exact = 3;
                byId[bg.winner].description = '3e place';
            }
            if (byId[bg.loser]) {
                byId[bg.loser].exact = 4;
                byId[bg.loser].description = '4e place';
            }
        }
    }
    // Classements des non-qualifiés : mêmes rangs de poule, départagés par
    // les confrontations de classement jouées (sinon critères sportifs).
    const compareStats = (a, b) => b.points - a.points || b.gd - a.gd || b.gf - a.gf || a.team.name.localeCompare(b.team.name, 'fr');
    const nonQualifiers = Object.values(byId).filter(r => { var _a; return !hasPlayoffs || r.groupPosition > Number((_a = rules.qualifiersPerGroup) !== null && _a !== void 0 ? _a : 2); });
    const classificationStats = {};
    nonQualifiers.forEach(r => classificationStats[r.team.id] = { points: 0, gd: 0, gf: 0 });
    classification.forEach(m => {
        const a = classificationStats[m.team1Id], b = classificationStats[m.team2Id];
        if (!a || !b || m.status !== 'finished' || m.score1 == null || m.score2 == null)
            return;
        const x = Number(m.score1), y = Number(m.score2);
        if (!Number.isFinite(x) || !Number.isFinite(y))
            return;
        a.gf += x;
        b.gf += y;
        a.gd += x - y;
        b.gd += y - x;
        if (x > y)
            a.points += 3;
        else if (y > x)
            b.points += 3;
        else {
            const res = resultOf(m);
            if (res)
                classificationStats[res.winner].points += 3;
            else {
                a.points++;
                b.points++;
            }
        }
    });
    const cmpNon = (a, b) => a.groupPosition - b.groupPosition ||
        classificationStats[b.team.id].points - classificationStats[a.team.id].points ||
        classificationStats[b.team.id].gd - classificationStats[a.team.id].gd ||
        classificationStats[b.team.id].gf - classificationStats[a.team.id].gf || compareStats(a, b);
    nonQualifiers.sort(cmpNon);
    const qualified = Object.values(byId).filter(r => { var _a; return hasPlayoffs && r.groupPosition <= Number((_a = rules.qualifiersPerGroup) !== null && _a !== void 0 ? _a : 2); });
    qualified.sort((a, b) => {
        var _a, _b;
        if (a.exact != null || b.exact != null)
            return ((_a = a.exact) !== null && _a !== void 0 ? _a : 999) - ((_b = b.exact) !== null && _b !== void 0 ? _b : 999);
        return b.level - a.level || a.groupPosition - b.groupPosition || compareStats(a, b);
    });
    const ordered = hasPlayoffs ? [...qualified, ...nonQualifiers] : nonQualifiers;
    // La position reste indicative jusqu'à la fin de toutes les rencontres.
    const relevant = fixtureList.filter(m => {
        var _a;
        return ((_a = m.stage) === null || _a === void 0 ? void 0 : _a.startsWith('Journée')) ||
            ['Phase Finale Principale', 'Tournoi Classement', 'Tournoi Consolante'].includes(m.group);
    });
    const finished = relevant.length > 0 && relevant.every(m => m.status === 'finished');
    return { rows: ordered.map((r, i) => ({ ...r, position: i + 1 })), finished };
};
const createTournamentPhases = (groupNames, poolSizes, playoffs, classification, twoPoolMode = 'cross') => {
    const fixtures = [];
    const rank = (group, position) => ({ kind: 'rank', group, position });
    const winner = matchId => ({ kind: 'winner', matchId });
    const loser = matchId => ({ kind: 'loser', matchId });
    const fixture = (id, stage, group, source1, source2) => ({
        id, stage, group, source1, source2, team1Id: null, team2Id: null,
        placeholder1: (source1 === null || source1 === void 0 ? void 0 : source1.kind) === 'rank' ? `${source1.position + 1}e ${source1.group}` : 'Vainqueur du tour précédent',
        placeholder2: (source2 === null || source2 === void 0 ? void 0 : source2.kind) === 'rank' ? `${source2.position + 1}e ${source2.group}` : 'Vainqueur du tour précédent',
        score1: null, score2: null, pens1: null, pens2: null, status: 'pending', events: []
    });
    if (playoffs && groupNames.length === 2 && twoPoolMode === 'same_rank') {
        // Formule directe : 1er A contre 1er B pour le titre, 2e A contre 2e B
        // pour les places 3-4, puis tous les autres rangs pour le classement.
        const [a, b] = groupNames;
        const places = Math.min(Number(poolSizes[0]) || 0, Number(poolSizes[1]) || 0);
        if (places >= 1)
            fixtures.push(fixture('ko-final', 'Grande Finale', 'Phase Finale Principale', rank(a, 0), rank(b, 0)));
        if (places >= 2)
            fixtures.push(fixture('ko-bronze', 'Match 3ème / 4ème place', 'Phase Finale Principale', rank(a, 1), rank(b, 1)));
        for (let position = 2; position < places; position++) {
            fixtures.push(fixture(`rank-direct-${position + 1}`, `Classement ${position * 2 + 1}ème / ${position * 2 + 2}ème place`, 'Tournoi Classement', rank(a, position), rank(b, position)));
        }
        return fixtures;
    }
    if (playoffs && groupNames.length === 2) {
        // Croisement officiel de deux poules : A1-B2 et B1-A2.
        // Le tableau est basé sur les rangs, pas sur l'ordre de saisie des équipes.
        const [a, b] = groupNames;
        fixtures.push(fixture('ko-semi-1', 'Demi-Finale 1', 'Phase Finale Principale', rank(a, 0), rank(b, 1)));
        fixtures.push(fixture('ko-semi-2', 'Demi-Finale 2', 'Phase Finale Principale', rank(b, 0), rank(a, 1)));
        fixtures.push(fixture('ko-final', 'Grande Finale', 'Phase Finale Principale', winner('ko-semi-1'), winner('ko-semi-2')));
        fixtures.push(fixture('ko-bronze', 'Match 3ème / 4ème place', 'Phase Finale Principale', loser('ko-semi-1'), loser('ko-semi-2')));
    }
    else if (playoffs) {
        const firsts = groupNames.map(g => rank(g, 0));
        const seconds = groupNames.map(g => rank(g, 1));
        const entrants = firsts.length + seconds.length;
        const bracketSize = 2 ** Math.ceil(Math.log2(entrants));
        const byes = bracketSize - entrants;
        // Exempts au premier tour : les premiers de poule, en priorité.
        const seeds = [...firsts, ...seconds];
        const exempt = seeds.slice(0, byes);
        const remaining = seeds.slice(byes);
        // Constituer des duels de poules distinctes si possible.
        const opening = [];
        while (remaining.length) {
            const a = remaining.shift();
            let j = remaining.findIndex(b => b.group !== a.group);
            if (j === -1)
                j = 0;
            const b = remaining.splice(j, 1)[0];
            const id = `ko-r${Math.log2(bracketSize)}-${opening.length + 1}`;
            fixtures.push(fixture(id, `${bracketSize === 4 ? 'Demi-Finale' : bracketSize === 8 ? 'Quart de Finale' : 'Huitième de Finale'} ${opening.length + 1}`, 'Phase Finale Principale', a, b));
            opening.push(winner(id));
        }
        let advancing = [];
        // Répartir les exemptés et les vainqueurs dans le tableau restant.
        const sources = [...exempt, ...opening];
        const middle = Math.ceil(sources.length / 2);
        for (let i = 0; i < middle; i++) {
            if (sources[i])
                advancing.push(sources[i]);
            if (sources[middle + i])
                advancing.push(sources[middle + i]);
        }
        let roundSize = advancing.length;
        let roundIndex = 1;
        let semifinalIds = bracketSize === 4 ? opening.map(source => source.matchId) : [];
        while (roundSize >= 2) {
            const next = [];
            const stage = roundSize === 2 ? 'Grande Finale' : roundSize === 4 ? 'Demi-Finale' : roundSize === 8 ? 'Quart de Finale' : 'Huitième de Finale';
            semifinalIds = roundSize === 4 ? [] : semifinalIds;
            for (let i = 0; i < advancing.length; i += 2) {
                const id = roundSize === 2 ? 'ko-final' : roundSize === 4 ? `ko-semi-${i / 2 + 1}` : `ko-round-${roundIndex}-${i / 2 + 1}`;
                fixtures.push(fixture(id, roundSize === 2 ? stage : `${stage} ${i / 2 + 1}`, 'Phase Finale Principale', advancing[i], advancing[i + 1]));
                if (roundSize === 4)
                    semifinalIds.push(id);
                next.push(winner(id));
            }
            advancing = next;
            roundSize = advancing.length;
            roundIndex++;
        }
        if (semifinalIds.length === 2)
            fixtures.push(fixture('ko-bronze', 'Match 3ème / 4ème place', 'Phase Finale Principale', loser(semifinalIds[0]), loser(semifinalIds[1])));
    }
    if (classification) {
        // Confrontations de classement entre clubs de même rang, jamais de la même poule.
        for (let place = 2; place < Math.max(...poolSizes); place++) {
            const groups = groupNames.filter((g, i) => poolSizes[i] > place);
            // Pour un nombre impair de poules, les trois dernières équipes
            // jouent un mini-championnat de classement (aucun exempt).
            const pairs = groups.length % 2 ? groups.length - 3 : groups.length;
            for (let i = 0; i < pairs; i += 2) {
                fixtures.push(fixture(`rank-${place + 1}-${i / 2 + 1}`, `Classement ${place + 1}e de poule — ${groups[i]} / ${groups[i + 1]}`, 'Tournoi Classement', rank(groups[i], place), rank(groups[i + 1], place)));
            }
            if (groups.length % 2 && groups.length >= 3) {
                const trio = groups.slice(-3);
                [[0, 1], [0, 2], [1, 2]].forEach(([a, b], i) => fixtures.push(fixture(`rank-${place + 1}-tri-${i + 1}`, `Classement ${place + 1}e de poule — ${trio[a]} / ${trio[b]}`, 'Tournoi Classement', rank(trio[a], place), rank(trio[b], place))));
            }
        }
    }
    return fixtures;
};
// ------------------------------------------------------------------------
// MULTI-TOURNOIS : catalogue et terrains communs, sans déplacer les données
// du tournoi historique (cslv_main_data et les clés cslv_*).
// ------------------------------------------------------------------------
const TODAY_LOCAL = () => {
    const d = new Date();
    return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
};
const initialTournaments = () => [{ id: 'principal', category: 'Principal', title: 'Tournoi actuel', date: TODAY_LOCAL(), published: true }];
const tournamentDocId = id => id === 'principal' ? 'cslv_main_data' : 'cslv_mt_' + id;
const tournamentStorageKey = (id, kind) => id === 'principal' ? 'cslv_' + kind : 'cslv_mt_' + id + '_' + kind;
const readLocalJson = (key, fallback) => {
    try {
        const value = localStorage.getItem(key);
        return value ? JSON.parse(value) : fallback;
    }
    catch (e) {
        return fallback;
    }
};
const cleanCategories = events => {
    const unique = new Map();
    for (const event of events || []) {
        if (!event || !/^[a-z0-9_-]{1,70}$/.test(event.id))
            continue;
        unique.set(event.id, {
            id: event.id,
            category: String(event.category || 'Catégorie').slice(0, 60),
            title: String(event.title || 'Tournoi').slice(0, 120),
            date: /^\d{4}-\d{2}-\d{2}$/.test(event.date || '') ? event.date : TODAY_LOCAL(),
            published: event.published !== false
        });
    }
    if (!unique.has('principal'))
        unique.set('principal', initialTournaments()[0]);
    return [...unique.values()];
};
// Publication par date : compatibilité avec les anciens catalogues (déjà visibles).
// Toute NOUVELLE date démarre masquée ; les autres catégories du même jour
// adoptent son état de publication. Ce filtre d'interface N'EST PAS une ACL Firebase.
const csvDayIsPublished = (events, date) => (events || [])
    .some(e => e.date === date && e.published !== false);
const csvDayIsFullyPublished = (events, date) => {
    const same = (events || []).filter(e => e.date === date);
    return same.length > 0 && same.every(e => e.published !== false);
};
const csvNewDayPublication = (events, date) => {
    const same = (events || []).filter(e => e.date === date);
    return same.length > 0 ? same.some(e => e.published !== false) : false;
};
const csvValidDay = value => /^\d{4}-\d{2}-\d{2}$/.test(value || '') &&
    Number.isFinite(Date.parse(value + 'T12:00:00'));
const csvPublicDay = (events, dayFromUrl, requestedTournament) => {
    if (csvValidDay(dayFromUrl))
        return dayFromUrl; // lien public verrouillé sur la date
    const desired = (events || []).find(e => e.id === requestedTournament);
    if (desired && csvDayIsPublished(events, desired.date))
        return desired.date;
    const days = [...new Set((events || []).filter(e => csvDayIsPublished(events, e.date)).map(e => e.date))].sort();
    return days.find(d => d >= TODAY_LOCAL()) || days[days.length - 1] || null;
};
const csvReadableDay = date => {
    if (!csvValidDay(date))
        return 'non publiée';
    return new Date(date + 'T12:00:00').toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
};
// Configuration publique Firebase déjà utilisée dans le lien de partage CSV.
// Cette clé de projet client n'est pas un secret ; les règles Firestore
// doivent toujours protéger l'écriture des données.
// V7.1 : configuration Firebase officielle extraite du site déjà publié.
const DEFAULT_CLOUD_CONFIG = {
  "apiKey": "AIzaSyBYFQkkpiDs-7dkiTHZOIgKgh8cqonuYTk",
  "projectId": "tournoi-cs-la-verpilliere",
  "authDomain": "tournoi-cs-la-verpilliere.firebaseapp.com"
};
const loadCloudConfig = () => ({ ...DEFAULT_CLOUD_CONFIG });
// Production : aucune connexion aux émulateurs n'est autorisée.
const csvConnectLocalEmulators = () => {
  if (!firebase.apps.length || firebase.app().options.projectId !== 'tournoi-cs-la-verpilliere')
    throw new Error('Projet Firebase officiel non reconnu');
  return firebase.firestore();
};
csvConnectLocalEmulators.connected = true;

const csvEnsureFirebaseAuth = async () => {
    const auth = firebase.auth();
    const user = await new Promise(resolve => {
        let unsubscribe = () => { };
        unsubscribe = auth.onAuthStateChanged(u => { unsubscribe(); resolve(u); }, () => resolve(null));
    });
    return user || await auth.signInAnonymously();
};
// Outil de résolution du planning général : propose des créneaux sans
// toucher aux scores, aux rencontres jouées, aux réservations ou aux finales.
const planningMinutes = value => {
    const parts = String(value || '').split(':').map(Number);
    return parts.length === 2 && parts.every(Number.isFinite) ? parts[0] * 60 + parts[1] : -1;
};
const planningTime = value => `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
// Le calendrier d'équipe doit TOUJOURS lire les horaires de matches,
// jamais l'ordre initial du tableau ou celui des journées.
const sortedMatchesForTeam = (allMatches, teamId) => (allMatches || [])
    .filter(m => teamId && (m.team1Id === teamId || m.team2Id === teamId))
    .slice().sort((a, b) => {
    const aTime = planningMinutes(a.startTime), bTime = planningMinutes(b.startTime);
    return (aTime < 0 ? 9999 : aTime) - (bTime < 0 ? 9999 : bTime) ||
        String(a.endTime || '').localeCompare(String(b.endTime || '')) ||
        String(a.id || '').localeCompare(String(b.id || ''));
});
const teamScheduleDiagnostics = (teamMatches, quickRestMinutes = 25, longWaitMinutes = 85) => {
    const rows = (teamMatches || []).map((match, index) => {
        const previous = index ? teamMatches[index - 1] : null;
        const start = planningMinutes(match.startTime);
        const lastEnd = previous ? planningMinutes(previous.endTime) : -1;
        const rest = previous && start >= 0 && lastEnd >= 0 ? start - lastEnd : null;
        return { match, rest, warning: rest === null ? null : rest < 0 ? 'overlap' : rest < quickRestMinutes ? 'quick' : rest > longWaitMinutes ? 'long' : null };
    });
    return { rows, quick: rows.filter(r => r.warning === 'quick' || r.warning === 'overlap').length,
        long: rows.filter(r => r.warning === 'long').length };
};
// Sélection de rencontres pour une vague alternée, en tenant compte de
// l'équité entre équipes, de leur temps de repos et des tours précédents.
// Le critère reste souple : si le calendrier est serré on autorise le match.
const chooseBalancedWave = (queue, maxFields, history, cursor) => {
    const roundOf = m => { const r = /Journée\s+(\d+)/i.exec(String(m.stage || '')); return r ? Number(r[1]) : null; };
    const members = m => [m.team1Id, m.team2Id].filter(Boolean);
    const allowed = m => {
        const thisRound = roundOf(m);
        if (thisRound === null)
            return true;
        return !queue.some(other => other !== m && roundOf(other) !== null && roundOf(other) < thisRound &&
            members(m).some(id => members(other).includes(id)));
    };
    const ranked = queue.map((m, index) => {
        let penalty = index * 0.6;
        for (const id of members(m)) {
            const state = history.get(id);
            if (!state) {
                penalty -= 75;
                continue;
            }
            const gap = cursor - state.end;
            if (gap < 20)
                penalty += 400;
            else if (gap < 30)
                penalty += 230;
            else if (gap < 45)
                penalty += 100;
            else if (gap < 60)
                penalty += 30;
            if (gap > 100)
                penalty -= Math.min(150, (gap - 100) * 2.2);
            penalty += Math.max(0, state.count - 1) * 14;
        }
        return { m, index, penalty };
    }).filter(x => allowed(x.m)).sort((a, b) => a.penalty - b.penalty || a.index - b.index);
    const options = ranked.slice(0, Math.min(36, ranked.length));
    if (!options.length)
        return queue.length ? [queue[0]] : [];
    let best = null;
    for (const first of options.slice(0, Math.min(22, options.length))) {
        const result = [first];
        const occupied = new Set(members(first.m));
        if (!first.m.exclusive) {
            for (const option of options) {
                if (result.length >= maxFields)
                    break;
                if (result.some(p => p.m === option.m) || option.m.exclusive || members(option.m).some(id => occupied.has(id)))
                    continue;
                result.push(option);
                members(option.m).forEach(id => occupied.add(id));
            }
        }
        // Remplir les terrains est prioritaire, à qualité de repos comparable.
        const fitness = result.reduce((sum, x) => sum + x.penalty, 0) - result.length * 260;
        if (!best || fitness < best.fitness)
            best = { result, fitness };
    }
    return best.result.map(x => x.m);
};
const planningKey = entry => `${entry.eventId}::${entry.kind}::${entry.id}`;
const planningOverlap = (a, b) => planningMinutes(a.startTime) < planningMinutes(b.endTime) && planningMinutes(b.startTime) < planningMinutes(a.endTime);
// Les deux horaires d'un terrain doivent inclure une rotation réelle.
// Important : 0 minute est une valeur valide, pas une valeur manquante.
const rotationMinutes = value => value === undefined || value === null || value === ''
    ? 5 : (Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 5);
// La pause commence à la fin du match qui libère le terrain.
const rotationOverlap = (startA, endA, pauseA, startB, endB, pauseB) =>
    startA < endB + pauseB && startB < endA + pauseA;
const planningRotationConflict = (a, b, pauseForEvent) => {
    if (a.kind !== 'match' || b.kind !== 'match' || !a.fieldId || a.fieldId !== b.fieldId ||
        !a.startTime || !a.endTime || !b.startTime || !b.endTime)
        return false;
    return rotationOverlap(planningMinutes(a.startTime), planningMinutes(a.endTime), pauseForEvent(a.eventId),
        planningMinutes(b.startTime), planningMinutes(b.endTime), pauseForEvent(b.eventId));
};
const planningConflict = (a, b) => {
    if (!a.startTime || !a.endTime || !b.startTime || !b.endTime || !planningOverlap(a, b))
        return false;
    const sameTeam = a.kind === 'match' && b.kind === 'match' && a.eventId === b.eventId &&
        [a.team1Id, a.team2Id].some(id => id && (id === b.team1Id || id === b.team2Id));
    return !!(a.kind === 'réservation' || b.kind === 'réservation' || a.exclusive || b.exclusive ||
        (a.fieldId && a.fieldId === b.fieldId) || sameTeam);
};
// V6.0 — diagnostic commun : conflits, temps de rotation et repos des équipes.
function csvPlanningHealth(entries, eventList, getRecord, limitShort = 25, limitLong = 85) {
    var _a;
    const conflicts = [];
    const rotation = [];
    const short = [];
    const long = [];
    const pause = id => { var _a, _b; return rotationMinutes((_b = (_a = getRecord(id)) === null || _a === void 0 ? void 0 : _a.config) === null || _b === void 0 ? void 0 : _b.breakDuration); };
    const list = (entries || []).filter(e => e.startTime && e.endTime);
    const nameOf = e => {
        const event = eventList.find(x => x.id === e.eventId);
        const data = getRecord(e.eventId) || {};
        const getName = id => { var _a; return ((_a = (data.teams || []).find(x => x.id === id)) === null || _a === void 0 ? void 0 : _a.name) || 'Équipe à déterminer'; };
        return ((event === null || event === void 0 ? void 0 : event.category) || 'Catégorie') + ' · ' + (e.kind === 'réservation' ? (e.title || 'Créneau réservé') :
            getName(e.team1Id) + ' – ' + getName(e.team2Id));
    };
    for (let i = 0; i < list.length; i++)
        for (let j = i + 1; j < list.length; j++) {
            const a = list[i], b = list[j];
            if (planningConflict(a, b))
                conflicts.push({ a, b, description: nameOf(a) + ' / ' + nameOf(b) });
            else if (planningRotationConflict(a, b, pause))
                rotation.push({ a, b, description: nameOf(a) + ' / ' + nameOf(b) });
        }
    const byTeam = new Map();
    for (const e of list) {
        if (e.kind !== 'match')
            continue;
        const data = getRecord(e.eventId) || {};
        for (const id of [e.team1Id, e.team2Id].filter(Boolean)) {
            // Ne compter que les équipes réellement connues du tournoi.
            const team = (data.teams || []).find(t => t.id === id);
            if (!team)
                continue;
            const key = e.eventId + '::' + id;
            if (!byTeam.has(key))
                byTeam.set(key, { name: team.name, category: ((_a = eventList.find(x => x.id === e.eventId)) === null || _a === void 0 ? void 0 : _a.category) || '', games: [] });
            byTeam.get(key).games.push(e);
        }
    }
    for (const { name, category, games } of byTeam.values()) {
        games.sort((a, b) => planningMinutes(a.startTime) - planningMinutes(b.startTime));
        for (let i = 1; i < games.length; i++) {
            const previous = games[i - 1], next = games[i];
            const minutes = planningMinutes(next.startTime) - planningMinutes(previous.endTime);
            if (minutes < 0)
                continue; // déjà compté dans les conflits
            const issue = { name, category, minutes, previous, next };
            if (minutes < limitShort)
                short.push(issue);
            if (minutes > limitLong)
                long.push(issue);
        }
    }
    return { conflicts, rotation, short, long };
}
const csvTrustedOffline = () => { try {
    return localStorage.getItem('cslv_offline_trusted_v60') === 'yes';
}
catch (e) {
    return false;
} };
function csvCachedTournament(id) { try {
    return localStorage.getItem(tournamentStorageKey(id, 'matches')) !== null;
}
catch (e) {
    return false;
} }
// V5.8 : journal des modifications (ne stocke JAMAIS le code PIN).
const csvHistoryKey = id => 'cslv_history_v58_' + String(id);
const csvAuditFields = ['score1', 'score2', 'pens1', 'pens2', 'status', 'mvp', 'mvpTeamId', 'events'];
const csvSnapshotScore = match => Object.fromEntries(csvAuditFields.map(k => [k,
    JSON.parse(JSON.stringify((match === null || match === void 0 ? void 0 : match[k]) === undefined ? null : match[k]))]));
const csvSameScore = (a, b) => JSON.stringify(csvSnapshotScore(a)) === JSON.stringify(csvSnapshotScore(b));
const csvAuditActor = () => {
    try {
        let value = localStorage.getItem('cslv_device_audit_id_v58');
        if (!value) {
            value = 'Poste-' + Math.random().toString(36).slice(2, 7).toUpperCase();
            localStorage.setItem('cslv_device_audit_id_v58', value);
        }
        return value;
    }
    catch (e) {
        return 'Organisateur';
    }
};
const csvAuditEntry = (kind, eventId, details = {}) => ({
    auditId: 'audit-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 9),
    kind, eventId, at: new Date().toISOString(), actor: csvAuditActor(), ...details
});
const csvRecordLocalAudit = (eventId, entry) => {
    try {
        const key = csvHistoryKey(eventId);
        const current = readLocalJson(key, []);
        if (!current.some(x => x.auditId === entry.auditId))
            localStorage.setItem(key, JSON.stringify([...current, entry].slice(-150)));
    }
    catch (e) {
        console.warn('Historique local', e);
    }
};
const csvMatchAudit = (eventId, previous, next, detail = 'Score / feuille de match') => previous && next && !csvSameScore(previous, next) ? csvAuditEntry('score', eventId, {
    matchId: next.id, detail, before: csvSnapshotScore(previous), after: csvSnapshotScore(next),
    matchLabel: String(next.stage || next.group || 'Match')
}) : null;
// Cette proposition ne déplace pas les rencontres commencées, les
// réservations, la petite finale ni la grande finale.
const csvBuildDelayPlan = (entries, options, pauseForEvent = () => 5) => {
    const from = planningMinutes(options === null || options === void 0 ? void 0 : options.from), minutes = Number(options === null || options === void 0 ? void 0 : options.minutes), field = (options === null || options === void 0 ? void 0 : options.field) || 'all';
    if (from < 0 || from >= 1440 || !Number.isInteger(minutes) || minutes < 1 || minutes > 90)
        return { error: 'Choisis une heure valide et un retard de 1 à 90 minutes.' };
    const candidates = (entries || []).filter(m => m.kind === 'match' && !planningImmutable(m) &&
        planningMinutes(m.startTime) >= from && (field === 'all' || m.fieldId === field));
    if (!candidates.length)
        return { error: 'Aucune rencontre à venir à décaler après cet horaire sur le terrain choisi.' };
    const movedKeys = new Set(candidates.map(planningKey));
    const updated = (entries || []).map(m => {
        if (!movedKeys.has(planningKey(m)))
            return m;
        const start = planningMinutes(m.startTime) + minutes;
        const end = planningMinutes(m.endTime) + minutes;
        return { ...m, startTime: planningTime(start), endTime: planningTime(end) };
    });
    if (updated.some(m => movedKeys.has(planningKey(m)) && planningMinutes(m.endTime) > 1440))
        return { error: 'Le décalage dépasse minuit pour au moins un match.' };
    for (let i = 0; i < updated.length; i++)
        for (let j = i + 1; j < updated.length; j++) {
            const a = updated[i], b = updated[j];
            if (!movedKeys.has(planningKey(a)) && !movedKeys.has(planningKey(b)))
                continue;
            if (planningConflict(a, b) || planningRotationConflict(a, b, pauseForEvent))
                return { error: `Conflit après décalage : ${a.category || 'Tournoi'} ${a.startTime} / ${b.category || 'Tournoi'} ${b.startTime}. Essaie « Tous les terrains » ou un autre horaire.` };
        }
    return { moves: updated.filter(m => movedKeys.has(planningKey(m))).map(m => {
            var _a;
            return ({
                eventId: m.eventId, id: m.id, fieldId: m.fieldId, category: m.category,
                from: (_a = (entries || []).find(x => planningKey(x) === planningKey(m))) === null || _a === void 0 ? void 0 : _a.startTime,
                to: m.startTime, endTime: m.endTime
            });
        }), updated, signature: planningSignature(entries || []), from, minutes, field };
};
const planningImmutable = item => item.kind === 'réservation' || item.exclusive ||
    ['finished', 'playing', 'live', 'started', 'in_progress'].includes(item.status) ||
    item.id === 'ko-final' || item.id === 'ko-bronze' || item.stage === 'Grande Finale' ||
    /3(?:ème|e)\s*\/\s*4/.test(String(item.stage || ''));
const csvBuildRestPlan = (entries, events, getRecord, shortLimit, longLimit) => {
    const working = entries.filter(m => m.startTime && m.endTime)
        .map(m => ({ ...m, startMinute: planningMinutes(m.startTime), endMinute: planningMinutes(m.endTime) }))
        .sort((a, b) => a.startMinute - b.startMinute || planningKey(a).localeCompare(planningKey(b)));
    const original = working.slice();
    const config = new Map(events.map(e => [e.id, getRecord(e.id)?.config || {}]));
    const knownTeams = new Map(events.map(e => [e.id, new Map((getRecord(e.id)?.teams || []).map(t => [t.id, t]))]));
    const pause = id => rotationMinutes(config.get(id)?.breakDuration);
    const teamKeys = match => [match.team1Id, match.team2Id].filter(id => knownTeams.get(match.eventId)?.has(id))
        .map(id => JSON.stringify([match.eventId, id]));
    const byTeam = new Map();
    working.forEach((m, i) => {
        if (m.kind !== 'match')
            return;
        for (const key of new Set(teamKeys(m))) {
            if (!byTeam.has(key))
                byTeam.set(key, []);
            byTeam.get(key).push(i);
        }
    });
    const candidates = working.flatMap((m, i) => {
        if (m.kind !== 'match' || (m.status && m.status !== 'pending') || planningImmutable(m) ||
            csvMatchHasProtectedData(m) || m.source1 || m.source2 || !m.fieldId)
            return [];
        const teams = knownTeams.get(m.eventId);
        const inPool = teams?.get(m.team1Id)?.group === m.group && teams?.get(m.team2Id)?.group === m.group;
        const league = config.get(m.eventId)?.format === 'round_robin' && m.group === 'Poule Unique';
        const duration = m.endMinute - m.startMinute;
        return (inPool || league) && !String(m.id).startsWith('ko-') && m.group &&
            duration > 0 && teamKeys(m).length === 2 ? [{ i, duration, keys: teamKeys(m) }] : [];
    });
    const measureTeam = (key, replacement) => {
        const games = byTeam.get(key).map(i => replacement?.get(i) || working[i])
            .sort((a, b) => a.startMinute - b.startMinute);
        let short = 0, long = 0, penalty = 0;
        for (let i = 1; i < games.length; i++) {
            const gap = games[i].startMinute - games[i - 1].endMinute;
            if (gap < 0)
                continue;
            if (gap < shortLimit) {
                short++;
                penalty += 2 * (shortLimit - gap);
            }
            if (gap > longLimit) {
                long++;
                penalty += gap - longLimit;
            }
        }
        return { short, long, penalty };
    };
    const totals = list => {
        const health = csvPlanningHealth(list, events, getRecord, shortLimit, longLimit);
        return { short: health.short.length, long: health.long.length };
    };
    const slot = ({startTime, endTime, fieldId, fieldName, startMinute, endMinute}) =>
        ({startTime, endTime, fieldId, fieldName, startMinute, endMinute});
    const conflict = (a, b) => planningConflict(a, b) || planningRotationConflict(a, b, pause);
    // Les créneaux de poule restent dans la même catégorie et gardent leur durée.
    // À chaque tour, retenir le meilleur échange parmi ceux qui améliorent le bilan.
    for (let pass = 0; pass < 16; pass++) {
        const baseline = new Map([...byTeam.keys()].map(key => [key, measureTeam(key)]));
        let best = null;
        for (let i = 0; i < candidates.length; i++) {
            const left = candidates[i], a = working[left.i];
            for (let j = i + 1; j < candidates.length; j++) {
                const right = candidates[j], b = working[right.i];
                if (a.eventId !== b.eventId || left.duration !== right.duration ||
                    ![...left.keys, ...right.keys].some(key => baseline.get(key).penalty))
                    continue;
                const keys = new Set([...left.keys, ...right.keys]);
                const swappedA = { ...a, ...slot(b) }, swappedB = { ...b, ...slot(a) };
                const replacement = new Map([[left.i, swappedA], [right.i, swappedB]]);
                let gain = 0, extraShort = 0, extraLong = 0;
                for (const key of keys) {
                    const before = baseline.get(key), after = measureTeam(key, replacement);
                    gain += before.penalty - after.penalty;
                    extraShort += after.short - before.short;
                    extraLong += after.long - before.long;
                }
                if (gain <= (best?.gain || 0) || extraShort > 0 || extraLong > 0)
                    continue;
                const cfg = config.get(a.eventId);
                if (cfg?.hasLunchBreak && [swappedA, swappedB].some(m =>
                    planningOverlap(m, { startTime: cfg.lunchStart, endTime: cfg.lunchEnd })))
                    continue;
                if (conflict(swappedA, swappedB) || working.some((m, k) => k !== left.i && k !== right.i &&
                    (conflict(swappedA, m) || conflict(swappedB, m))))
                    continue;
                best = { gain, left, right, swappedA, swappedB };
            }
        }
        if (!best)
            break;
        working[best.left.i] = best.swappedA;
        working[best.right.i] = best.swappedB;
    }
    const moves = working.flatMap((m, i) => {
        const previous = original[i];
        if (m.startTime === previous.startTime && m.fieldId === previous.fieldId)
            return [];
        const teams = knownTeams.get(m.eventId);
        return [{ eventId: m.eventId, category: m.category, id: m.id,
            label: [m.team1Id, m.team2Id].map(id => teams.get(id).name).join(' – '),
            from: previous.startTime, fromField: previous.fieldName || previous.fieldId,
            to: m.startTime, endTime: m.endTime, fieldId: m.fieldId, fieldName: m.fieldName || m.fieldId }];
    });
    return { moves, before: totals(original), after: totals(working), shortLimit, longLimit };
};
const planningSignature = items => JSON.stringify(items.map(x => [
    planningKey(x), x.startTime, x.endTime, x.fieldId, x.exclusive || false, x.status || ''
]));
// Signature métier stable du calendrier : ne dépend ni de l'ordre des matchs,
// ni des métadonnées Firebase, ni des champs absents devenus null.
// Elle protège bien les horaires, les équipes, les résultats et les statuts.
const matchPlanningSignature = matches => JSON.stringify((matches || []).map(m => {
    var _a, _b, _c, _d, _e, _f, _g;
    return [
        String((_a = m.id) !== null && _a !== void 0 ? _a : ''), String((_b = m.startTime) !== null && _b !== void 0 ? _b : ''), String((_c = m.endTime) !== null && _c !== void 0 ? _c : ''),
        String((_d = m.fieldId) !== null && _d !== void 0 ? _d : ''), !!m.exclusive, String(m.status || 'pending'),
        String((_e = m.team1Id) !== null && _e !== void 0 ? _e : ''), String((_f = m.team2Id) !== null && _f !== void 0 ? _f : ''), String((_g = m.group) !== null && _g !== void 0 ? _g : ''),
        m.score1 == null ? '' : String(m.score1), m.score2 == null ? '' : String(m.score2),
        m.pens1 == null ? '' : String(m.pens1), m.pens2 == null ? '' : String(m.pens2)
    ];
}).sort((a, b) => a[0].localeCompare(b[0])));
const tournamentPlanningSignature = data => {
    const c = (data === null || data === void 0 ? void 0 : data.config) || {};
    return JSON.stringify({
        matches: matchPlanningSignature(data === null || data === void 0 ? void 0 : data.matches),
        reserved: (c.reservedSlots || []).map(r => {
            var _a, _b, _c, _d;
            return [
                String((_a = r.id) !== null && _a !== void 0 ? _a : ''), String((_b = r.startTime) !== null && _b !== void 0 ? _b : ''), String((_c = r.endTime) !== null && _c !== void 0 ? _c : ''),
                String((_d = r.fieldId) !== null && _d !== void 0 ? _d : ''), !!r.exclusive
            ];
        }).sort((a, b) => a[0].localeCompare(b[0])),
        settings: [String(c.startTime || '09:00'), Number(c.duration || 15),
            rotationMinutes(c.breakDuration), !!c.hasLunchBreak,
            String(c.lunchStart || ''), String(c.lunchEnd || '')]
    });
};
const applyAlternationToFreshMatches = (fresh, planned) => {
    // Partir de Firestore et ne remplacer que les champs de programmation.
    // Cela protège les buteurs, les événements, les notes, les scores, etc.
    const lookup = new Map((planned || []).map(m => [String(m.id), m]));
    return (fresh || []).map(m => {
        const next = lookup.get(String(m.id));
        return next ? { ...m, startTime: next.startTime, endTime: next.endTime,
            fieldId: next.fieldId, fieldName: next.fieldName, exclusive: !!next.exclusive } : m;
    });
};
const planningConflictPairs = items => {
    const pairs = [];
    for (let i = 0; i < items.length; i++)
        for (let j = i + 1; j < items.length; j++)
            if (planningConflict(items[i], items[j]))
                pairs.push([items[i], items[j]]);
    return pairs;
};
const buildPlanningRepair = (entries, fields) => {
    const scheduled = entries.map(e => ({ ...e }));
    const fieldsToTry = fields.filter(f => f && f.id);
    const blocked = new Set();
    const moved = new Map();
    const candidateOptions = (item, others) => {
        const original = planningMinutes(item.startTime);
        const duration = planningMinutes(item.endTime) - original;
        if (original < 0 || duration <= 0 || duration > 180 || !fieldsToTry.length)
            return null;
        const preferred = [...fieldsToTry].sort((a, b) => (a.id === item.fieldId ? -1 : 0) - (b.id === item.fieldId ? -1 : 0));
        // Ne pas repousser un match de poule/de classement après sa finale.
        const categoryFinal = others.find(x => x.eventId === item.eventId &&
            (x.id === 'ko-final' || x.stage === 'Grande Finale'));
        const latest = Math.min(23 * 60 + 55 - duration, categoryFinal ? planningMinutes(categoryFinal.startTime) - duration : 23 * 60 + 55 - duration);
        const earliest = Math.max(7 * 60, Math.min(original, 8 * 60));
        const minStart = Math.ceil(earliest / 5) * 5;
        const origStart = Math.ceil(original / 5) * 5;
        const trialTimes = [];
        for (let minute = origStart; minute <= latest; minute += 5)
            trialTimes.push(minute);
        for (let minute = origStart - 5; minute >= minStart; minute -= 5)
            trialTimes.push(minute);
        for (const minute of trialTimes)
            for (const field of preferred) {
                const proposal = { ...item, startTime: planningTime(minute), endTime: planningTime(minute + duration),
                    fieldId: field.id, fieldName: field.name };
                if (!others.some(other => planningConflict(proposal, other)))
                    return proposal;
            }
        return null;
    };
    for (let iteration = 0; iteration < 250; iteration++) {
        const conflicts = planningConflictPairs(scheduled);
        const pair = conflicts.find(([a, b]) => !blocked.has([planningKey(a), planningKey(b)].sort().join('|')));
        if (!pair)
            break;
        const [a, b] = pair;
        const lockA = planningImmutable(a), lockB = planningImmutable(b);
        const pairKey = [planningKey(a), planningKey(b)].sort().join('|');
        if (lockA && lockB) {
            blocked.add(pairKey);
            continue;
        }
        let candidate;
        if (lockA)
            candidate = b;
        else if (lockB)
            candidate = a;
        else
            candidate = planningMinutes(a.startTime) <= planningMinutes(b.startTime) ? b : a;
        const key = planningKey(candidate);
        const others = scheduled.filter(x => planningKey(x) !== key);
        const proposal = candidateOptions(candidate, others);
        if (!proposal) {
            blocked.add(pairKey);
            continue;
        }
        const index = scheduled.findIndex(x => planningKey(x) === key);
        scheduled[index] = proposal;
        if (!moved.has(key))
            moved.set(key, { original: entries.find(x => planningKey(x) === key) });
        moved.get(key).next = proposal;
    }
    return {
        moves: [...moved.values()].map(({ original, next }) => ({
            eventId: original.eventId, id: original.id, category: original.category,
            title: original.stage || 'Match', from: `${original.startTime} · ${original.fieldName || 'Terrain'}`,
            to: `${next.startTime} · ${next.fieldName || 'Terrain'}`,
            startTime: next.startTime, endTime: next.endTime, fieldId: next.fieldId, fieldName: next.fieldName
        })),
        unresolved: planningConflictPairs(scheduled),
        signature: planningSignature(entries)
    };
};
// Alternance en vagues : une catégorie occupe tous les terrains disponibles,
// puis la seconde catégorie les utilise au créneau suivant. Le premier tournoi
// est l'ordre voulu par l'organisateur ; on ne touche jamais aux scores.
const buildAlternatingWaves = (pair, allEvents, fields) => {
    if (pair.length !== 2 || !fields.length)
        return { error: 'Choisis 2 tournois du même jour et au moins un terrain.' };
    if (pair.some(p => !(p.data.matches || []).length))
        return { error: 'Génère d’abord les calendriers des deux tournois.' };
    const isPending = m => !m.status || m.status === 'pending';
    // Les matchs joués ou en cours ne bougent jamais. Les autres rencontres
    // peuvent être réorganisées après le dernier créneau verrouillé.
    const locked = pair.flatMap(p => (p.data.matches || []).filter(m => !isPending(m) && m.startTime && m.endTime)
        .map(m => ({ ...m, eventId: p.event.id, kind: 'match' })));
    if (pair.every(p => (p.data.matches || []).every(m => !isPending(m))))
        return { error: 'Aucun match restant à alterner : les deux tournois sont déjà terminés ou en cours.' };
    const ids = new Set(pair.map(p => p.event.id));
    const phases = new Set(['Phase Finale Principale', 'Phase Finale', 'Tournoi Classement', 'Tournoi Consolante']);
    const baseTime = p => { var _a; return Math.max(0, planningMinutes(((_a = p.data.config) === null || _a === void 0 ? void 0 : _a.startTime) || '09:00')); };
    const pause = p => { var _a; return rotationMinutes((_a = p.data.config) === null || _a === void 0 ? void 0 : _a.breakDuration); };
    const pauseByEvent = new Map(allEvents.map(p => { var _a; return [p.event.id, rotationMinutes((_a = p.data.config) === null || _a === void 0 ? void 0 : _a.breakDuration)]; }));
    const hasRotationConflict = (a, b) => planningRotationConflict(a, b, id => { var _a; return (_a = pauseByEvent.get(id)) !== null && _a !== void 0 ? _a : 5; });
    const duration = (m, p) => {
        var _a;
        const a = planningMinutes(m.startTime), b = planningMinutes(m.endTime);
        const n = b - a;
        return (a >= 0 && n > 0 && n <= 180) ? n : (Number((_a = p.data.config) === null || _a === void 0 ? void 0 : _a.duration) || 15);
    };
    const fixed = allEvents.flatMap(p => {
        var _a;
        const fixtures = ids.has(p.event.id) ? [] : (p.data.matches || []).filter(x => x.startTime && x.endTime)
            .map(x => ({ ...x, eventId: p.event.id, kind: 'match' }));
        const reserved = (((_a = p.data.config) === null || _a === void 0 ? void 0 : _a.reservedSlots) || []).filter(x => x.startTime && x.endTime)
            .map(x => ({ ...x, eventId: p.event.id, kind: 'réservation' }));
        return [...fixtures, ...reserved];
    });
    const occupied = [...fixed, ...locked];
    const planned = new Map(pair.map(p => [p.event.id, []]));
    const teamHistory = new Map(pair.map(p => [p.event.id, new Map()]));
    // Si des rencontres ont déjà commencé, elles comptent dans la rotation.
    [...locked].sort((a, b) => planningMinutes(a.startTime) - planningMinutes(b.startTime)).forEach(m => {
        const history = teamHistory.get(m.eventId);
        if (!history)
            return;
        [m.team1Id, m.team2Id].filter(Boolean).forEach(id => {
            const last = history.get(id);
            history.set(id, { end: Math.max(planningMinutes(m.endTime), (last === null || last === void 0 ? void 0 : last.end) || 0), count: ((last === null || last === void 0 ? void 0 : last.count) || 0) + 1 });
        });
    });
    const firstTime = Math.max(...pair.map(baseTime));
    let cursor = Math.max(firstTime, ...locked.map(m => planningMinutes(m.endTime) + (pauseByEvent.get(m.eventId) ?? 5)));
    const lunchCollision = (candidate, p) => {
        const cfg = p.data.config || {};
        return !!(cfg.hasLunchBreak && cfg.lunchStart && cfg.lunchEnd &&
            planningOverlap(candidate, { startTime: cfg.lunchStart, endTime: cfg.lunchEnd }));
    };
    const placeBatch = (p, list, exclusive = false) => {
        if (!list.length)
            return true;
        // Une vague = même horaire pour tous les matchs de cette catégorie.
        // S'il reste un seul match, les terrains inutilisés restent libres.
        // Une même équipe ne peut jouer deux rencontres dans une même vague.
        // On sélectionne les matchs compatibles, même s'ils ne sont pas contigus
        // dans le calendrier initial (cas fréquent avec 6+ équipes par poule).
        const limit = exclusive ? 1 : fields.length;
        const games = exclusive ? [list[0]] : chooseBalancedWave(list, limit, teamHistory.get(p.event.id), cursor);
        if (!games.length)
            return false;
        const maxDuration = Math.max(...games.map(m => duration(m, p)));
        for (let begin = Math.max(cursor, baseTime(p)); begin + maxDuration <= 1440; begin++) {
            const proposals = games.map((m, i) => ({
                ...m, eventId: p.event.id, kind: 'match', exclusive: exclusive || !!m.exclusive,
                fieldId: fields[i].id, fieldName: fields[i].name,
                startTime: planningTime(begin), endTime: planningTime(begin + duration(m, p))
            }));
            if (proposals.some(x => lunchCollision(x, p)))
                continue;
            if (proposals.some(x => occupied.some(y => planningConflict(x, y) || hasRotationConflict(x, y))))
                continue;
            if (proposals.some((x, i) => proposals.slice(0, i).some(y => planningConflict(x, y))))
                continue;
            // Même catégorie : une équipe ne joue jamais deux matchs simultanément.
            if (proposals.some((x, i) => proposals.slice(0, i).some(y => [x.team1Id, x.team2Id].some(id => id && (id === y.team1Id || id === y.team2Id)))))
                continue;
            occupied.push(...proposals);
            planned.get(p.event.id).push(...proposals);
            const history = teamHistory.get(p.event.id);
            proposals.forEach(match => [match.team1Id, match.team2Id].filter(Boolean).forEach(id => {
                const last = history.get(id);
                history.set(id, { end: Math.max(planningMinutes(match.endTime), (last === null || last === void 0 ? void 0 : last.end) || 0), count: ((last === null || last === void 0 ? void 0 : last.count) || 0) + 1 });
            }));
            const selected = new Set(games.map(m => m.id));
            for (let i = list.length - 1; i >= 0; i--)
                if (selected.has(list[i].id))
                    list.splice(i, 1);
            cursor = begin + maxDuration + pause(p);
            return true;
        }
        return false;
    };
    // Les matchs de poule ont priorité ; alternance par groupes de 2 terrains.
    const pools = pair.map(p => ({ p, queue: (p.data.matches || [])
            .filter(m => isPending(m) && !phases.has(m.group))
            .sort((a, b) => String(a.startTime || '').localeCompare(String(b.startTime || '')) || String(a.id).localeCompare(String(b.id))) }));
    let waveCount = 0;
    while (pools.some(x => x.queue.length)) {
        for (const item of pools) {
            if (!item.queue.length)
                continue;
            if (!placeBatch(item.p, item.queue))
                return { error: `Impossible de placer une vague de ${item.p.event.category}. Vérifie les réservations et la pause de midi.` };
            waveCount++;
        }
    }
    // Tours à élimination directe : respecte la profondeur des liens de qualification.
    const preliminary = pair.map(p => {
        const all = p.data.matches || [];
        const byId = new Map(all.map(m => [m.id, m]));
        const depth = (m, seen = new Set()) => {
            if (seen.has(m.id))
                return 0;
            const deps = [m.source1, m.source2].filter(x => x && (x.kind === 'winner' || x.kind === 'loser'))
                .map(x => byId.get(x.matchId)).filter(Boolean);
            if (deps.length)
                return Math.max(...deps.map(d => 1 + depth(d, new Set([...seen, m.id]))));
            return /Demi-Finale/.test(m.stage || '') ? 2 : /Quart/.test(m.stage || '') ? 1 : 0;
        };
        const matches = all.filter(m => isPending(m) && phases.has(m.group) && m.group !== 'Tournoi Classement' && m.group !== 'Tournoi Consolante' &&
            m.id !== 'ko-final' && m.id !== 'ko-bronze' && m.stage !== 'Grande Finale' && !/3(?:ème|e)\s*\/\s*4/.test(String(m.stage || '')));
        return { p, levels: matches.map(m => ({ m, level: depth(m) })) };
    });
    const levels = [...new Set(preliminary.flatMap(x => x.levels.map(y => y.level)))].sort((a, b) => a - b);
    for (const level of levels) {
        const chunks = preliminary.map(x => ({ p: x.p, queue: x.levels.filter(y => y.level === level).map(y => y.m) }));
        while (chunks.some(x => x.queue.length))
            for (const item of chunks) {
                if (item.queue.length && !placeBatch(item.p, item.queue))
                    return { error: 'Impossible de placer un tour de phase finale.' };
            }
    }
    // Les matchs de classement avant les petites et grandes finales.
    const rankings = pair.map(p => ({ p, queue: (p.data.matches || [])
            .filter(m => isPending(m) && (m.group === 'Tournoi Classement' || m.group === 'Tournoi Consolante'))
            .sort((a, b) => csvPlacementStart(b) - csvPlacementStart(a)) }));
    while (rankings.some(x => x.queue.length))
        for (const item of rankings) {
            if (!item.queue.length)
                continue;
            // Les places chiffrées occupent des créneaux successifs.
            const next = item.queue[0];
            const batch = csvPlacementStart(next) ? [next] : item.queue;
            if (!placeBatch(item.p, batch))
                return { error: 'Impossible de programmer les matchs de classement.' };
            if (batch !== item.queue)
                item.queue.shift();
        }
    // La petite puis la grande finale de chaque catégorie sont seules,
    // sur un créneau exclusif, y compris vis-à-vis des autres catégories.
    for (const p of pair) {
        const all = p.data.matches || [];
        const bronze = all.find(m => isPending(m) && (m.id === 'ko-bronze' || /3(?:ème|e)\s*\/\s*4/.test(String(m.stage || ''))));
        const final = all.find(m => isPending(m) && (m.id === 'ko-final' || m.stage === 'Grande Finale'));
        for (const m of [bronze, final].filter(Boolean)) {
            if (!placeBatch(p, [m], true))
                return { error: `Impossible d'isoler les finales de ${p.event.category}.` };
        }
    }
    const updatedById = {};
    const moves = [];
    for (const p of pair) {
        const lookup = new Map(planned.get(p.event.id).map(m => [m.id, m]));
        updatedById[p.event.id] = (p.data.matches || []).map(m => {
            const chosen = lookup.get(m.id);
            if (!chosen)
                return m;
            const updated = { ...m, fieldId: chosen.fieldId, fieldName: chosen.fieldName,
                startTime: chosen.startTime, endTime: chosen.endTime, exclusive: chosen.exclusive };
            if (m.startTime !== updated.startTime || m.fieldId !== updated.fieldId || !!m.exclusive !== !!updated.exclusive) {
                moves.push({ eventId: p.event.id, category: p.event.category, id: m.id, stage: m.stage,
                    from: (m.startTime || '--:--') + ' · ' + (m.fieldName || 'Terrain'),
                    to: updated.startTime + ' · ' + updated.fieldName });
            }
            return updated;
        });
    }
    return { updatedById, moves, waveCount,
        signature: JSON.stringify(pair.map(p => [p.event.id, tournamentPlanningSignature(p.data)])) };
};
// Plan d'alternance pour DEUX catégories le même jour.
// Aucun match joué n'est déplacé. Les créneaux réservés et les autres
// catégories restent fixes ; les finales sont isolées sur tous les terrains.
const buildAlternatingSchedule = (pair, allEvents, fields) => {
    if (pair.length !== 2 || !fields.length)
        return { error: 'Choisis deux tournois et au moins un terrain.' };
    if (pair.some(p => !(p.data.matches || []).length))
        return { error: 'Génère d’abord le calendrier des deux catégories.' };
    if (pair.some(p => (p.data.matches || []).some(m => m.status !== 'pending')))
        return { error: 'Alternance disponible avant le premier match. Des rencontres ont déjà commencé : utilise les ajustements manuels.' };
    const pairIds = new Set(pair.map(p => p.event.id));
    const phases = new Set(['Phase Finale Principale', 'Phase Finale', 'Tournoi Classement', 'Tournoi Consolante']);
    const duration = (match, p) => {
        var _a;
        const from = planningMinutes(match.startTime), to = planningMinutes(match.endTime);
        const diff = to - from;
        const fallback = Number((_a = p.data.config) === null || _a === void 0 ? void 0 : _a.duration) || 15;
        return from >= 0 && to > from && diff <= 180 ? diff : fallback;
    };
    const others = allEvents.flatMap(p => {
        var _a;
        const source = (pairIds.has(p.event.id) ? [] : (p.data.matches || []));
        const fixtures = source.filter(m => m.startTime && m.endTime).map(m => ({ ...m, eventId: p.event.id, kind: 'match' }));
        const slots = (((_a = p.data.config) === null || _a === void 0 ? void 0 : _a.reservedSlots) || []).filter(m => m.startTime && m.endTime)
            .map(m => ({ ...m, eventId: p.event.id, kind: 'réservation' }));
        return [...fixtures, ...slots];
    });
    const occupied = [...others];
    const byEvent = new Map(pair.map(p => [p.event.id, []]));
    const afterField = new Map(fields.map(f => [f.id, 0]));
    const fieldCount = new Map(fields.map(f => [f.id, 0]));
    const lastCategory = new Map();
    const startOf = p => { var _a; return Math.max(0, planningMinutes(((_a = p.data.config) === null || _a === void 0 ? void 0 : _a.startTime) || '09:00')); };
    const pauseOf = p => { var _a; return rotationMinutes((_a = p.data.config) === null || _a === void 0 ? void 0 : _a.breakDuration); };
    const pauseByEvent = new Map(allEvents.map(p => { var _a; return [p.event.id, rotationMinutes((_a = p.data.config) === null || _a === void 0 ? void 0 : _a.breakDuration)]; }));
    const hasRotationConflict = (a, b) => planningRotationConflict(a, b, id => { var _a; return (_a = pauseByEvent.get(id)) !== null && _a !== void 0 ? _a : 5; });
    const earliestStart = Math.min(...pair.map(startOf));
    const ready = (candidate, p) => {
        if (occupied.some(x => planningConflict(candidate, x) || hasRotationConflict(candidate, x)))
            return false;
        const pause = pauseOf(p);
        const overlapTeam = occupied.some(x => x.kind === 'match' && x.eventId === p.event.id &&
            [candidate.team1Id, candidate.team2Id].some(id => id && (id === x.team1Id || id === x.team2Id)) &&
            planningMinutes(x.endTime) <= planningMinutes(candidate.startTime) &&
            planningMinutes(candidate.startTime) - planningMinutes(x.endTime) < pause);
        return !overlapTeam;
    };
    const place = (match, p, frontier = earliestStart, forceExclusive = false) => {
        const minutes = duration(match, p);
        if (!Number.isFinite(minutes) || minutes < 1 || minutes > 180)
            return null;
        const exclusive = forceExclusive || !!match.exclusive;
        const options = exclusive ? [fields.find(f => f.id === match.fieldId) || fields[0]] : fields;
        let best = null;
        for (const field of options) {
            for (let begin = Math.max(startOf(p), frontier, afterField.get(field.id) || 0); begin + minutes <= 1440; begin++) {
                const candidate = { ...match, eventId: p.event.id, kind: 'match', exclusive,
                    startTime: planningTime(begin), endTime: planningTime(begin + minutes),
                    fieldId: field.id, fieldName: field.name };
                const cfg = p.data.config || {};
                if (cfg.hasLunchBreak && cfg.lunchStart && cfg.lunchEnd &&
                    planningOverlap(candidate, { startTime: cfg.lunchStart, endTime: cfg.lunchEnd }))
                    continue;
                if (!ready(candidate, p))
                    continue;
                const repeat = lastCategory.get(field.id) === p.event.id ? 1 : 0;
                const score = [begin, repeat, fieldCount.get(field.id) || 0];
                if (!best || score[0] < best.score[0] ||
                    (score[0] === best.score[0] && (score[1] < best.score[1] ||
                        (score[1] === best.score[1] && score[2] < best.score[2]))))
                    best = { candidate, score };
                break;
            }
        }
        if (!best)
            return null;
        const result = best.candidate;
        occupied.push(result);
        byEvent.get(p.event.id).push(result);
        afterField.set(result.fieldId, planningMinutes(result.endTime) + pauseOf(p));
        fieldCount.set(result.fieldId, (fieldCount.get(result.fieldId) || 0) + 1);
        lastCategory.set(result.fieldId, p.event.id);
        return result;
    };
    const groupBy = p => [...(p.data.matches || []).filter(m => !phases.has(m.group))]
        .sort((a, b) => String(a.startTime || '').localeCompare(String(b.startTime || '')) || String(a.id).localeCompare(String(b.id)));
    const groupQueue = pair.map(p => ({ p, queue: groupBy(p) }));
    while (groupQueue.some(g => g.queue.length)) {
        for (const g of groupQueue) {
            if (!g.queue.length)
                continue;
            const m = g.queue.shift();
            if (!place(m, g.p))
                return { error: `Impossible de placer les matchs de poules de ${g.p.event.category} sans conflit.` };
        }
    }
    const afterScheduledMatches = () => Math.max(earliestStart, ...occupied.filter(x => pairIds.has(x.eventId) && x.kind === 'match')
        .map(x => planningMinutes(x.endTime) + (pauseByEvent.get(x.eventId) ?? 5)));
    let frontier = afterScheduledMatches();
    const prelim = pair.map(p => {
        const list = (p.data.matches || []).filter(m => phases.has(m.group) &&
            m.group !== 'Tournoi Classement' && m.group !== 'Tournoi Consolante' &&
            m.id !== 'ko-final' && m.id !== 'ko-bronze' && m.stage !== 'Grande Finale' &&
            !/3(?:ème|e)\s*\/\s*4/.test(String(m.stage || '')));
        const indexes = new Map((p.data.matches || []).map(m => [m.id, m]));
        const depth = (m, seen = new Set()) => {
            if (seen.has(m.id))
                return 0;
            const deps = [m.source1, m.source2].filter(s => s && (s.kind === 'winner' || s.kind === 'loser'))
                .map(s => indexes.get(s.matchId)).filter(Boolean);
            if (deps.length)
                return Math.max(...deps.map(d => 1 + depth(d, new Set([...seen, m.id]))));
            if (/Demi-Finale/.test(m.stage || ''))
                return 2;
            if (/Quart/.test(m.stage || ''))
                return 1;
            return 0;
        };
        return { p, levels: list.map(m => ({ m, depth: depth(m) })) };
    });
    const depthValues = [...new Set(prelim.flatMap(x => x.levels.map(y => y.depth)))].sort((a, b) => a - b);
    for (const depth of depthValues) {
        const wave = prelim.map(x => ({ p: x.p, queue: x.levels.filter(y => y.depth === depth).map(y => y.m) }));
        while (wave.some(x => x.queue.length)) {
            for (const x of wave) {
                if (x.queue.length && !place(x.queue.shift(), x.p, frontier))
                    return { error: `Impossible de placer un tour de qualification de ${x.p.event.category}.` };
            }
        }
        frontier = afterScheduledMatches();
    }
    const ranks = pair.map(p => ({ p, nextPlacement: frontier, queue: (p.data.matches || [])
            .filter(m => m.group === 'Tournoi Classement' || m.group === 'Tournoi Consolante')
            .sort((a, b) => csvPlacementStart(b) - csvPlacementStart(a)) }));
    while (ranks.some(x => x.queue.length)) {
        for (const x of ranks) {
            if (!x.queue.length)
                continue;
            const match = x.queue.shift();
            const numbered = csvPlacementStart(match) > 0;
            const placed = place(match, x.p, numbered ? x.nextPlacement : frontier);
            if (!placed)
                return { error: `Impossible de placer les matchs de classement de ${x.p.event.category}.` };
            if (numbered)
                x.nextPlacement = planningMinutes(placed.endTime) + pauseOf(x.p);
        }
    }
    frontier = afterScheduledMatches();
    // Chaque catégorie finit par sa petite finale puis sa grande finale,
    // chacune seule sur TOUS les terrains, y compris ceux de l'autre catégorie.
    for (const p of pair) {
        const all = p.data.matches || [];
        const bronze = all.find(m => m.id === 'ko-bronze' || /3(?:ème|e)\s*\/\s*4/.test(String(m.stage || '')));
        const finale = all.find(m => m.id === 'ko-final' || m.stage === 'Grande Finale');
        for (const match of [bronze, finale].filter(Boolean)) {
            const placed = place(match, p, frontier, true);
            if (!placed)
                return { error: `Impossible de réserver la finale de ${p.event.category} sur tous les terrains.` };
            frontier = planningMinutes(placed.endTime) + pauseOf(p);
        }
    }
    const updatedById = {};
    const moves = [];
    for (const p of pair) {
        const planned = new Map(byEvent.get(p.event.id).map(m => [m.id, m]));
        updatedById[p.event.id] = (p.data.matches || []).map(m => {
            const result = planned.get(m.id);
            if (!result)
                return m;
            const updated = { ...m, fieldId: result.fieldId, fieldName: result.fieldName,
                startTime: result.startTime, endTime: result.endTime, exclusive: result.exclusive };
            if (m.startTime !== updated.startTime || m.fieldId !== updated.fieldId || !!m.exclusive !== !!updated.exclusive) {
                moves.push({ eventId: p.event.id, category: p.event.category, id: m.id, stage: m.stage,
                    from: (m.startTime || '--:--') + ' · ' + (m.fieldName || 'Terrain'),
                    to: updated.startTime + ' · ' + updated.fieldName });
            }
            return updated;
        });
    }
    return { updatedById, moves, signature: JSON.stringify(pair.map(p => [p.event.id, tournamentPlanningSignature(p.data)])) };
};
// Ne compare que les informations modifiées par la saisie de journée.
// Déplacer un match ou modifier son terrain ne doit pas déclencher de faux conflit.
const dayEntryMatchSignature = m => JSON.stringify({
    team1Id: (m === null || m === void 0 ? void 0 : m.team1Id) || null, team2Id: (m === null || m === void 0 ? void 0 : m.team2Id) || null, group: (m === null || m === void 0 ? void 0 : m.group) || '',
    score1: (m === null || m === void 0 ? void 0 : m.score1) == null ? null : Number(m.score1),
    score2: (m === null || m === void 0 ? void 0 : m.score2) == null ? null : Number(m.score2),
    pens1: (m === null || m === void 0 ? void 0 : m.pens1) == null ? null : Number(m.pens1),
    pens2: (m === null || m === void 0 ? void 0 : m.pens2) == null ? null : Number(m.pens2),
    status: (m === null || m === void 0 ? void 0 : m.status) || 'pending', mvp: (m === null || m === void 0 ? void 0 : m.mvp) || '', mvpTeamId: (m === null || m === void 0 ? void 0 : m.mvpTeamId) || null,
    events: ((m === null || m === void 0 ? void 0 : m.events) || []).filter(e => e.type === 'goal').map(e => ({ type: e.type, player: e.player, teamId: e.teamId }))
});
const dayEntryCleanScore = value => value === null || value === undefined || value === '' ? null : Number(value);
const dayEntryIsKnockout = m => ['Phase Finale Principale', 'Tournoi Classement', 'Tournoi Consolante'].includes(m.group) ||
    /finale|classement|élimination/i.test(String(m.group || ''));
// Résolution des finalistes après un score saisi depuis la feuille de journée.
// Elle utilise les mêmes sources de qualification que la feuille de match classique.
function refreshDayEntryKnockouts(list, teamList, rules) {
    let updated = list;
    const groups = rules.format === 'round_robin' ? ['Poule Unique']
        : rules.poolMode === 'two_large' ? ['Poule A', 'Poule B']
            : rules.autoGroups === true && configuredPoolSizes(teamList.length, rules)
                ? configuredPoolSizes(teamList.length, rules).map((_, i) => alphabetPoolName(i))
                : Array.isArray(rules.customGroups) && rules.customGroups.length ? rules.customGroups
                    : Array.from({ length: Math.min(8, Math.max(2, Number(rules.numberOfGroups) || 2)) }, (_, i) => alphabetPoolName(i));
    const complete = group => {
        const fixtures = updated.filter(m => { var _a; return m.group === group && ((_a = m.stage) === null || _a === void 0 ? void 0 : _a.startsWith('Journée')); });
        return fixtures.length > 0 && fixtures.every(m => m.status === 'finished' && m.score1 != null && m.score2 != null);
    };
    const sourceTeam = src => {
        var _a;
        if (!src)
            return null;
        if (src.kind === 'rank')
            return complete(src.group) ? ((_a = standingsFor(teamList, updated, src.group, rules)[src.position]) === null || _a === void 0 ? void 0 : _a.team.id) || null : null;
        const result = resultOf(updated.find(m => m.id === src.matchId));
        return src.kind === 'winner' ? (result === null || result === void 0 ? void 0 : result.winner) || null : src.kind === 'loser' ? (result === null || result === void 0 ? void 0 : result.loser) || null : null;
    };
    const legacySource = (m, side) => {
        const a = groups[0], b = groups[1];
        if (groups.length === 1) {
            if (m.id === 'ko-semi-1')
                return { kind: 'rank', group: a, position: side === 1 ? 0 : 3 };
            if (m.id === 'ko-semi-2')
                return { kind: 'rank', group: a, position: side === 1 ? 1 : 2 };
        }
        if (groups.length === 2) {
            const old = {
                'ko-semi-1': [{ kind: 'rank', group: a, position: 0 }, { kind: 'rank', group: b, position: 1 }],
                'ko-semi-2': [{ kind: 'rank', group: b, position: 0 }, { kind: 'rank', group: a, position: 1 }],
                'cons-semi-1': [{ kind: 'rank', group: a, position: 2 }, { kind: 'rank', group: b, position: 3 }],
                'cons-semi-2': [{ kind: 'rank', group: b, position: 2 }, { kind: 'rank', group: a, position: 3 }],
                'cons-final': [{ kind: 'winner', matchId: 'cons-semi-1' }, { kind: 'winner', matchId: 'cons-semi-2' }],
                'rank-7-8': [{ kind: 'loser', matchId: 'cons-semi-1' }, { kind: 'loser', matchId: 'cons-semi-2' }]
            };
            if (old[m.id])
                return old[m.id][side - 1];
        }
        if (m.id === 'ko-final')
            return { kind: 'winner', matchId: side === 1 ? 'ko-semi-1' : 'ko-semi-2' };
        return null;
    };
    for (let pass = 0; pass < 6; pass++) {
        updated = updated.map(m => {
            if (!['Phase Finale Principale', 'Tournoi Classement', 'Tournoi Consolante'].includes(m.group) || m.status === 'finished')
                return m;
            const s1 = m.source1 || legacySource(m, 1), s2 = m.source2 || legacySource(m, 2);
            if (!s1 && !s2)
                return m;
            const a = sourceTeam(s1), b = sourceTeam(s2);
            return a === m.team1Id && b === m.team2Id ? m : { ...m, team1Id: a || null, team2Id: b || null };
        });
    }
    return updated;
}
// Composant commun : la même fenêtre « Feuille de Match » dans
// « Calendrier & Scores » ET dans « Saisie journée ».
// V7.4 — Contrôle de score large et utilisable sur iPhone.
function CsvScoreStepper({ value, onChange, label }) {
    const current = Number.isFinite(Number(value)) && value !== null ? Number(value) : 0;
    return React.createElement('div', { className: 'csv-v74-stepper', role: 'group', 'aria-label': label },
        React.createElement('button', { type: 'button', onClick: () => onChange(Math.max(0, current - 1)),
            className: 'csv-v74-stepper-button',
            'aria-label': 'Retirer un but à ' + label }, '−'),
        React.createElement('input', { type: 'number', min: '0', max: '99', inputMode: 'numeric', value: value == null ? '' : value,
            onChange: e => onChange(e.target.value === '' ? null : Math.min(99, Math.max(0, Number(e.target.value)))),
            'aria-label': 'Score ' + label, className: 'csv-v74-stepper-input' }),
        React.createElement('button', { type: 'button', onClick: () => onChange(Math.min(99, current + 1)),
            className: 'csv-v74-stepper-button',
            'aria-label': 'Ajouter un but à ' + label }, '+'));
}
function MatchDetailModal({ editingMatch, setEditingMatch, getTeam, fields, goalTeamId, setGoalTeamId, goalScorerName, setGoalScorerName, onSave, onClose, categoryLabel = '', readOnlySchedule = false, requireKnownTeams = false, saving = false, saveError = '' }) {
    var _a, _b, _c, _d;
    if (!editingMatch)
        return null;
    return (React.createElement("div", { className: "fixed inset-0 bg-black/85 backdrop-blur-sm z-[100] flex items-center justify-center p-0 sm:p-4" },
        React.createElement("div", { className: "csv-mobile-editor bg-[#150709] border border-red-900 rounded-2xl max-w-lg w-full p-4 sm:p-6 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto" },
            React.createElement("div", { className: "flex justify-between items-center pb-2 border-b border-red-950" },
                React.createElement("div", null,
                    React.createElement("h3", { className: "font-bold text-white text-base" },
                        "Feuille de Match",
                        categoryLabel ? ` · ${categoryLabel}` : ''),
                    React.createElement("div", { className: "flex items-center gap-2 mt-1" },
                        React.createElement("span", { className: "bg-red-950 border border-red-900/60 text-xs text-amber-300 font-bold px-2.5 py-1 rounded" }, editingMatch.group || 'Match'),
                        !readOnlySchedule ? React.createElement("input", { type: "text", value: editingMatch.stage || 'Match', onChange: (e) => setEditingMatch({ ...editingMatch, stage: e.target.value }), placeholder: "Journ\u00E9e 1, Demi-Finale...", className: "bg-[#0b0304] border border-red-900/60 text-xs text-white px-2 py-1 rounded w-36 font-bold" }) : React.createElement("span", { className: "text-xs text-slate-300 px-2 py-1" }, editingMatch.stage || 'Match'))),
                React.createElement("button", { onClick: onClose, className: "text-slate-400 hover:text-white p-1" }, "\u2715")),
            React.createElement("label", { className: "block rounded-xl border border-amber-900/30 bg-[#1d0a0f] p-3 text-xs text-slate-300" },
                "\uD83C\uDFDF Terrain du match \u00B7 ",
                editingMatch.startTime || '--:--',
                "\u2013",
                editingMatch.endTime || '--:--',
                React.createElement("select", { value: editingMatch.fieldId || '', disabled: readOnlySchedule, onChange: e => { const f = fields.find(x => x.id === e.target.value); setEditingMatch(old => ({ ...old, fieldId: e.target.value, fieldName: (f === null || f === void 0 ? void 0 : f.name) || old.fieldName })); }, className: "mt-2 w-full bg-[#0b0304] text-white border border-red-900 rounded-lg px-3 py-2" },
                    React.createElement("option", { value: "", disabled: true }, "Choisir le terrain"),
                    fields.map(f => React.createElement("option", { key: f.id, value: f.id }, f.name))),
                !readOnlySchedule && React.createElement("span", { className: "mt-2 block text-[11px] text-slate-400" }, "Le changement est contr\u00F4l\u00E9 \u00E0 l'enregistrement. Si le terrain est occup\u00E9, utilise \u2194 dans le calendrier pour modifier aussi l'heure.")),
            React.createElement("div", { className: "csv-v74-score-grid bg-[#0b0304] p-3 rounded-xl border border-red-950 text-center" },
                React.createElement("div", { className: "csv-v74-score-side" },
                    React.createElement("span", { className: "text-xs font-bold text-slate-300 block truncate mb-1" }, getTeam(editingMatch.team1Id).name),
                    React.createElement(CsvScoreStepper, { value: editingMatch.score1, label: getTeam(editingMatch.team1Id).name, onChange: score1 => setEditingMatch(old => ({ ...old, score1 })) })),
                React.createElement("span", { className: "csv-v74-versus" }, "VS"),
                React.createElement("div", { className: "csv-v74-score-side" },
                    React.createElement("span", { className: "text-xs font-bold text-slate-300 block truncate mb-1" }, getTeam(editingMatch.team2Id).name),
                    React.createElement(CsvScoreStepper, { value: editingMatch.score2, label: getTeam(editingMatch.team2Id).name, onChange: score2 => setEditingMatch(old => ({ ...old, score2 })) }))),
            editingMatch.score1 !== null && editingMatch.score1 === editingMatch.score2 && editingMatch.group && (editingMatch.group.includes('Finale') || editingMatch.group.includes('Consolante') || editingMatch.group.includes('Classement') || editingMatch.group.includes('Élimination')) && (React.createElement("div", { className: "bg-[#1f0a0d] border-2 border-amber-500/70 p-3.5 rounded-xl space-y-2" },
                React.createElement("div", { className: "flex items-center justify-between" },
                    React.createElement("span", { className: "text-xs font-black text-amber-300 uppercase tracking-wider flex items-center gap-1.5" }, "\uD83E\uDD45 Tirs au But obligatoires (\u00C9galit\u00E9)"),
                    React.createElement("span", { className: "text-[10px] text-amber-400/80 font-bold" }, "Un vainqueur requis")),
                React.createElement("p", { className: "text-[11px] text-slate-300" }, "Ce match est \u00E0 \u00E9limination directe. Renseignez les tirs r\u00E9ussis pour d\u00E9signer le vainqueur qualifi\u00E9 :"),
                React.createElement("div", { className: "flex items-center justify-around gap-4 pt-1" },
                    React.createElement("div", { className: "flex items-center gap-2" },
                        React.createElement("span", { className: "text-xs font-bold text-white" },
                            getTeam(editingMatch.team1Id).name,
                            " :"),
                        React.createElement("input", { type: "number", min: "0", value: (_c = editingMatch.pens1) !== null && _c !== void 0 ? _c : '', placeholder: "0", onChange: (e) => setEditingMatch({ ...editingMatch, pens1: e.target.value === '' ? null : parseInt(e.target.value) }), className: "w-14 h-9 bg-[#0b0304] border border-amber-500/60 rounded-lg text-center font-mono font-bold text-amber-300 text-base" })),
                    React.createElement("span", { className: "text-xs text-slate-500 font-bold" }, "T.A.B."),
                    React.createElement("div", { className: "flex items-center gap-2" },
                        React.createElement("span", { className: "text-xs font-bold text-white" },
                            getTeam(editingMatch.team2Id).name,
                            " :"),
                        React.createElement("input", { type: "number", min: "0", value: (_d = editingMatch.pens2) !== null && _d !== void 0 ? _d : '', placeholder: "0", onChange: (e) => setEditingMatch({ ...editingMatch, pens2: e.target.value === '' ? null : parseInt(e.target.value) }), className: "w-14 h-9 bg-[#0b0304] border border-amber-500/60 rounded-lg text-center font-mono font-bold text-amber-300 text-base" }))))),
            React.createElement("div", null,
                React.createElement("span", { className: "text-[11px] font-bold text-slate-400 uppercase block mb-1.5" }, "Statut de la rencontre"),
                React.createElement("div", { className: "grid grid-cols-3 gap-2" }, [
                    { id: 'pending', label: 'À venir' },
                    { id: 'live', label: 'En direct' },
                    { id: 'finished', label: 'Terminé' }
                ].map(st => (React.createElement("button", { key: st.id, onClick: () => setEditingMatch({ ...editingMatch, status: st.id }), className: `py-2 text-xs font-bold rounded-xl border transition ${editingMatch.status === st.id ? 'bg-amber-500 text-slate-950 border-amber-400' : 'bg-[#0b0304] border-red-950 text-slate-400'}` }, st.label))))),
            React.createElement("div", { className: "bg-[#0b0304] p-3 rounded-xl border border-red-950 space-y-2" },
                React.createElement("span", { className: "text-xs font-bold text-amber-300 block" }, "\u2B50 Homme du Match (MVP)"),
                (() => {
                    const t1 = getTeam(editingMatch.team1Id);
                    const t2 = getTeam(editingMatch.team2Id);
                    const allPlayers = [
                        ...(t1.players || []).map(p => ({ player: p, teamName: t1.name, teamId: t1.id })),
                        ...(t2.players || []).map(p => ({ player: p, teamName: t2.name, teamId: t2.id }))
                    ];
                    return (React.createElement("div", { className: "space-y-1.5" },
                        React.createElement("select", { value: allPlayers.findIndex(item => item.player === editingMatch.mvp && item.teamId === editingMatch.mvpTeamId) >= 0
                                ? String(allPlayers.findIndex(item => item.player === editingMatch.mvp && item.teamId === editingMatch.mvpTeamId))
                                : '', onChange: (e) => {
                                const index = e.target.value === '' ? -1 : Number(e.target.value);
                                const player = allPlayers[index];
                                setEditingMatch({ ...editingMatch, mvp: player ? player.player : '', mvpTeamId: player ? player.teamId : null });
                            }, className: "w-full bg-[#18080a] border border-red-900/60 rounded-lg p-2 text-xs text-white" },
                            React.createElement("option", { value: "" }, "-- Choisir le meilleur joueur du match --"),
                            allPlayers.length > 0 ? (allPlayers.map((item, idx) => (React.createElement("option", { key: idx, value: String(idx) },
                                item.player,
                                " (",
                                item.teamName,
                                ")")))) : (React.createElement("option", { disabled: true, value: "" }, "Aucun joueur dans les effectifs (saisir manuellement ci-dessous)"))),
                        React.createElement("input", { type: "text", placeholder: "Ou saisir un nom manuellement...", value: editingMatch.mvp || '', onChange: (e) => setEditingMatch({ ...editingMatch, mvp: e.target.value, mvpTeamId: null }), className: "w-full bg-[#18080a] border border-red-900/60 rounded-lg px-2.5 py-1 text-[11px] text-slate-300 placeholder-slate-600" })));
                })()),
            React.createElement("div", { className: "bg-[#0b0304] p-3 rounded-xl border border-red-950 space-y-2" },
                React.createElement("span", { className: "text-xs font-bold text-amber-300 block" }, "\u26BD Ajouter un But"),
                React.createElement("div", { className: "flex flex-col sm:flex-row gap-2" },
                    React.createElement("select", { value: goalTeamId || editingMatch.team1Id || '', onChange: (e) => {
                            setGoalTeamId(e.target.value);
                            setGoalScorerName('');
                        }, className: "bg-[#18080a] border border-red-900/60 rounded-lg p-1.5 text-xs text-white" },
                        React.createElement("option", { value: editingMatch.team1Id }, getTeam(editingMatch.team1Id).name),
                        React.createElement("option", { value: editingMatch.team2Id }, getTeam(editingMatch.team2Id).name)),
                    (() => {
                        const currentTeamId = goalTeamId || editingMatch.team1Id;
                        const activeTeam = getTeam(currentTeamId);
                        const players = activeTeam.players || [];
                        return (React.createElement("div", { className: "flex-1 flex gap-1.5" },
                            React.createElement("select", { value: goalScorerName, onChange: (e) => setGoalScorerName(e.target.value), className: "flex-1 bg-[#18080a] border border-red-900/60 rounded-lg p-1.5 text-xs text-white" },
                                React.createElement("option", { value: "" }, "-- Choisir le buteur --"),
                                players.map((p, idx) => (React.createElement("option", { key: idx, value: p }, p))),
                                React.createElement("option", { value: "__custom__" }, "Autre (saisie libre)")),
                            (!players.length || goalScorerName === '__custom__') && (React.createElement("input", { type: "text", placeholder: "Nom...", onChange: (e) => setGoalScorerName(e.target.value), className: "w-28 bg-[#18080a] border border-red-900/60 rounded-lg p-1.5 text-xs text-white" }))));
                    })()),
                React.createElement("button", { onClick: () => {
                        const finalName = goalScorerName === '__custom__' ? '' : goalScorerName;
                        const effectiveTeamId = goalTeamId || editingMatch.team1Id;
                        if (!finalName.trim() || !effectiveTeamId)
                            return;
                        const isT1 = effectiveTeamId === editingMatch.team1Id;
                        setEditingMatch({
                            ...editingMatch,
                            score1: isT1 ? (Number(editingMatch.score1) || 0) + 1 : Number(editingMatch.score1) || 0,
                            score2: !isT1 ? (Number(editingMatch.score2) || 0) + 1 : Number(editingMatch.score2) || 0,
                            events: [...(editingMatch.events || []), { id: Date.now(), type: 'goal', player: finalName.trim(), teamId: effectiveTeamId }]
                        });
                        setGoalScorerName('');
                    }, className: "w-full py-1.5 bg-[#20080c] text-amber-300 font-bold rounded-lg text-xs border border-amber-500/30" }, "+ Enregistrer le but (+1 score)"),
                (editingMatch.events || []).some(e => e.type === 'goal') && React.createElement("div", { className: "border-t border-red-900/60 pt-2 space-y-1.5" },
                    React.createElement("span", { className: "text-[11px] text-slate-400 font-bold" }, "Buteurs enregistr\u00E9s"),
                    React.createElement("div", { className: "flex flex-wrap gap-1.5" }, (editingMatch.events || []).map((goal, index) => goal.type === 'goal' && React.createElement("span", { key: goal.id || index, className: "inline-flex items-center gap-1 rounded-md border border-red-900/70 bg-[#200d11] text-xs text-white px-2 py-1" },
                        goal.player,
                        " \u00B7 ",
                        getTeam(goal.teamId).name,
                        React.createElement("button", { type: "button", title: "Retirer ce but", "aria-label": 'Retirer le but de ' + goal.player, onClick: () => setEditingMatch(old => {
                                const item = (old.events || [])[index];
                                if (!item)
                                    return old;
                                const first = item.teamId === old.team1Id;
                                return { ...old, events: (old.events || []).filter((_, i) => i !== index),
                                    score1: first && Number(old.score1) > 0 ? Number(old.score1) - 1 : old.score1,
                                    score2: !first && Number(old.score2) > 0 ? Number(old.score2) - 1 : old.score2 };
                            }), className: "px-1 font-black text-rose-300" }, "\u2715")))))),
            saveError && React.createElement("p", { role: "alert", className: "rounded-lg border border-rose-700/70 bg-rose-950/40 px-3 py-2 text-xs text-rose-200" },
                "\u26A0 ",
                saveError),
            React.createElement("div", { className: "csv-mobile-editor-actions flex justify-end gap-2 pt-2 border-t border-red-950" },
                React.createElement("button", { onClick: onClose, className: "px-3 py-1.5 text-xs text-slate-400" }, "Annuler"),
                React.createElement("button", { onClick: () => {
                    const a = getTeam(editingMatch.team1Id).name, b = getTeam(editingMatch.team2Id).name;
                    if (!window.confirm('Confirmer l’enregistrement du match ?\n' + a + ' ' +
                        (editingMatch.score1 ?? '–') + ' - ' + (editingMatch.score2 ?? '–') + ' ' + b +
                        '\nStatut : ' + (editingMatch.status || 'pending'))) return;
                    onSave();
                }, disabled: saving || (requireKnownTeams && (!editingMatch.team1Id || !editingMatch.team2Id)), className: "min-h-[44px] disabled:opacity-40 px-5 py-2 bg-gradient-to-r from-amber-500 to-amber-600 text-slate-950 font-black rounded-xl text-xs" }, saving ? 'Enregistrement…' : 'Valider & Enregistrer')))));
}
// Les cartes restent compactes ; un clic ouvre la fenêtre habituelle.
function DayEntryMatchCard({ event, match, teams, fields, onOpen }) {
    var _a;
    const team = id => teams.find(t => t.id === id) || { name: 'Équipe à déterminer', players: [] };
    const a = team(match.team1Id), b = team(match.team2Id);
    const status = match.status || 'pending';
    const score = match.score1 != null && match.score2 != null ? `${match.score1} - ${match.score2}` : 'VS';
    const cardFrame = match.id === 'ko-final' ? 'bg-amber-950/20 border-amber-500/70' :
        match.id === 'ko-bronze' ? 'bg-[#211016] border-amber-700/50' : 'bg-[#150709] border-red-950';
    return React.createElement("article", { className: `rounded-xl border p-3 sm:p-3.5 shadow-lg min-w-0 ${cardFrame}` },
        React.createElement("button", { type: "button", onClick: () => onOpen(event, match, teams), "aria-label": 'Ouvrir la feuille de match : ' + a.name + ' contre ' + b.name, className: "w-full text-left block rounded-lg focus-visible:outline-amber-400 touch-manipulation" },
            React.createElement("div", { className: "flex flex-wrap justify-between items-center gap-1.5 text-[10px] sm:text-xs text-slate-400 mb-1.5" },
                React.createElement("span", { className: "font-mono text-amber-400 font-bold" },
                    match.startTime || '--:--',
                    " \u2022 ",
                    match.fieldName || ((_a = fields.find(f => f.id === match.fieldId)) === null || _a === void 0 ? void 0 : _a.name) || 'Terrain'),
                React.createElement("span", { className: "px-1.5 py-0.5 rounded text-[9px] sm:text-[10px] font-black uppercase bg-red-950 text-amber-300" }, event.category)),
            React.createElement("div", { className: "flex flex-wrap items-center gap-1.5 mb-1.5 text-[10px] sm:text-xs" },
                React.createElement("span", { className: "px-1.5 py-0.5 rounded font-black uppercase bg-red-950 text-amber-300" },
                    match.group ? `${match.group} • ` : '',
                    match.stage || 'Match'),
                React.createElement("span", { className: status === 'live' ? 'text-emerald-400 font-black animate-pulse' : status === 'finished' ? 'text-amber-300 font-bold' : 'text-cyan-400 font-bold' }, status === 'live' ? '● Live' : status === 'finished' ? 'Terminé' : 'À venir')),
            React.createElement("div", { className: "flex items-center justify-between gap-1 py-1" },
                React.createElement("div", { className: "flex items-center gap-1.5 flex-1 min-w-0" },
                    React.createElement(CsvTeamLogo, { team: a, size: 24 }),
                    React.createElement("span", { className: "font-bold text-white text-xs sm:text-sm truncate" }, match.team1Id ? a.name : (match.placeholder1 || 'Équipe à déterminer'))),
                React.createElement("div", { className: "bg-[#0b0304] px-2.5 py-1 rounded border border-red-950 font-mono font-black text-white text-xs sm:text-base min-w-[54px] text-center" }, score),
                React.createElement("div", { className: "flex items-center justify-end gap-1.5 flex-1 min-w-0 text-right" },
                    React.createElement("span", { className: "font-bold text-white text-xs sm:text-sm truncate" }, match.team2Id ? b.name : (match.placeholder2 || 'Équipe à déterminer')),
                    React.createElement(CsvTeamLogo, { team: b, size: 24 }))),
            React.createElement("div", { className: "flex justify-end mt-1.5 text-[11px] font-bold text-amber-300" }, "\u270F\uFE0F Ouvrir la feuille de match")));
}
function DayEntryPanel({ date, events, records, fields, onSave, hubStatus }) {
    const [filter, setFilter] = useState('all');
    const [category, setCategory] = useState('all');
    const [activeEntry, setActiveEntry] = useState(null);
    const [editingMatch, setEditingMatch] = useState(null);
    const [goalTeamId, setGoalTeamId] = useState('');
    const [goalScorerName, setGoalScorerName] = useState('');
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState('');
    const [savedNotice, setSavedNotice] = useState('');
    const openMatch = (event, match, teams) => {
        setSavedNotice('');
        setActiveEntry({ event, teams, base: JSON.parse(JSON.stringify(match)) });
        setEditingMatch(JSON.parse(JSON.stringify(match)));
        setGoalTeamId(match.team1Id || '');
        setGoalScorerName('');
        setSaveError('');
    };
    const closeMatch = () => { if (!saving) {
        setEditingMatch(null);
        setActiveEntry(null);
        setSaveError('');
    } };
    const saveMatch = async () => {
        if (!activeEntry || !editingMatch || saving)
            return;
        setSaving(true);
        setSaveError('');
        try {
            // Only the score/status/player data is written from here. Scheduling is read-only.
            await onSave(activeEntry.event.id, editingMatch, activeEntry.base);
            setSavedNotice('✅ Résultat enregistré sur Firebase. Les classements, statistiques et calendriers sont actualisés.');
            setEditingMatch(null);
            setActiveEntry(null);
        }
        catch (err) {
            setSaveError((err === null || err === void 0 ? void 0 : err.message) || String(err));
        }
        finally {
            setSaving(false);
        }
    };
    const getModalTeam = id => (activeEntry === null || activeEntry === void 0 ? void 0 : activeEntry.teams.find(t => t.id === id)) || { id, name: 'Équipe à déterminer', players: [] };
    const fixtures = events.flatMap(event => {
        var _a;
        return (((_a = records[event.id]) === null || _a === void 0 ? void 0 : _a.matches) || []).filter(m => m.kind !== 'reservation' && m.kind !== 'réservation')
            .map(match => { var _a; return ({ event, match, teams: ((_a = records[event.id]) === null || _a === void 0 ? void 0 : _a.teams) || [] }); });
    })
        .filter(x => category === 'all' || x.event.id === category)
        .filter(x => filter === 'all' || (filter === 'pending' ? (x.match.status || 'pending') === 'pending' : x.match.status === filter))
        .sort((a, b) => String(a.match.startTime || '99:99').localeCompare(String(b.match.startTime || '99:99')) || String(a.match.fieldName || '').localeCompare(String(b.match.fieldName || '') || a.event.category.localeCompare(b.event.category, 'fr')));
    const allCount = events.reduce((n, e) => { var _a; return n + (((_a = records[e.id]) === null || _a === void 0 ? void 0 : _a.matches) || []).filter(m => m.kind !== 'reservation' && m.kind !== 'réservation').length; }, 0);
    return React.createElement("section", { className: "max-w-7xl mx-auto px-3 sm:px-6 py-5 pb-28 space-y-4" },
        React.createElement("div", { className: "space-y-1" },
            React.createElement("h1", { className: "text-xl sm:text-2xl font-black text-amber-300" }, "\uD83D\uDCDD Saisie de la journ\u00E9e"),
            React.createElement("p", { className: "text-xs sm:text-sm text-slate-300" },
                "Toutes les rencontres du ",
                date.split('-').reverse().join('/'),
                " : ",
                allCount,
                " match(s), ",
                events.length,
                " cat\u00E9gorie(s). Ouvre chaque match dans sa feuille de match pour saisir scores, buteurs, MVP et statut."),
            React.createElement("p", { className: "text-[11px] text-slate-400" }, "La m\u00EAme fen\u00EAtre \u00AB Feuille de Match \u00BB s'ouvre que dans \u00AB Calendrier & Scores \u00BB. Ferme-la pour retrouver tous les matchs de la journ\u00E9e.")),
        React.createElement("div", { className: "grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 rounded-xl bg-[#1b080c] border border-red-950 p-3" },
            React.createElement("label", { className: "text-xs text-amber-300" },
                "Cat\u00E9gorie",
                React.createElement("select", { value: category, onChange: e => setCategory(e.target.value), className: "mt-1 block w-full min-h-[44px] rounded-lg bg-[#0b0304] border border-red-900 text-white px-3" },
                    React.createElement("option", { value: "all" }, "Toutes les cat\u00E9gories"),
                    events.map(e => React.createElement("option", { key: e.id, value: e.id }, e.category)))),
            React.createElement("label", { className: "text-xs text-amber-300" },
                "Afficher",
                React.createElement("select", { value: filter, onChange: e => setFilter(e.target.value), className: "mt-1 block w-full min-h-[44px] rounded-lg bg-[#0b0304] border border-red-900 text-white px-3" },
                    React.createElement("option", { value: "all" }, "Tous les matchs"),
                    React.createElement("option", { value: "pending" }, "\u00C0 venir"),
                    React.createElement("option", { value: "live" }, "En direct"),
                    React.createElement("option", { value: "finished" }, "Termin\u00E9s"))),
            React.createElement("div", { className: "self-end text-xs text-slate-300 pb-2" },
                fixtures.length,
                " rencontre(s) affich\u00E9e(s)")),
        savedNotice && React.createElement("p", { role: "status", className: "rounded-lg border border-emerald-800 bg-emerald-950/30 p-3 text-emerald-200 text-xs" }, savedNotice),
        hubStatus !== 'online' ? React.createElement("div", { role: "alert", className: "rounded-lg border border-rose-700 p-3 text-rose-200 text-xs" }, "\u26A0 Synchronisation Firebase indisponible : les scores ne peuvent pas \u00EAtre enregistr\u00E9s.") : null,
        fixtures.length === 0 ? React.createElement("div", { className: "border border-red-900 rounded-xl p-8 text-center text-slate-400 text-sm" }, "Aucune rencontre pr\u00E9vue pour cette journ\u00E9e et ces filtres.") :
            React.createElement("div", { className: "grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5 sm:gap-4 items-start" }, fixtures.map(({ event, match, teams }) => React.createElement(DayEntryMatchCard, { key: event.id + '|' + match.id, event: event, match: match, teams: teams, fields: fields, onOpen: openMatch }))),
        editingMatch && React.createElement(MatchDetailModal, { editingMatch: editingMatch, setEditingMatch: setEditingMatch, getTeam: getModalTeam, fields: fields, goalTeamId: goalTeamId, setGoalTeamId: setGoalTeamId, goalScorerName: goalScorerName, setGoalScorerName: setGoalScorerName, onSave: saveMatch, onClose: closeMatch, categoryLabel: (activeEntry === null || activeEntry === void 0 ? void 0 : activeEntry.event.category) || '', readOnlySchedule: true, requireKnownTeams: true, saving: saving, saveError: saveError }));
}
// V6.9 — La page de garde utilise le catalogue PUBLIC existant, jamais une copie de données.
// Elle est réservée au raccourci spectateur : les liens QR datés gardent l'accès direct.
// V7.4 — Accueil spectator : même design que la maquette, vraies données Firebase.
function csvPlacementStart(match) {
    const pair = String(match.stage || '').match(/(\d+)(?:ème|e)?\s*[\/–-]\s*(\d+)(?:ème|e)?\s*place/i);
    if (pair) return Number(pair[1]);
    const legacy = String(match.id || '').match(/^rank-(\d+)-(\d+)$/);
    return legacy && Number(legacy[2]) === Number(legacy[1]) + 1 && Number(legacy[1]) >= 5
        ? Number(legacy[1]) : 0;
}

// Les journées affichées suivent le planning de chaque poule après déplacement.
function csvCalendarRounds(matches) {
    const groups = new Map();
    const rounds = new Map();
    const scheduled = matches.filter(m => m.group && /^Journée\s+\d+$/i.test(m.stage || '') &&
        m.team1Id && m.team2Id && planningMinutes(m.startTime) >= 0)
        .sort((a, b) => planningMinutes(a.startTime) - planningMinutes(b.startTime) ||
            String(a.fieldId || '').localeCompare(String(b.fieldId || '')) || String(a.id).localeCompare(String(b.id)));
    for (const match of scheduled) {
        if (!groups.has(match.group))
            groups.set(match.group, { number: 1, teams: new Set() });
        const round = groups.get(match.group);
        if (round.teams.has(match.team1Id) || round.teams.has(match.team2Id)) {
            round.number++;
            round.teams.clear();
        }
        round.teams.add(match.team1Id);
        round.teams.add(match.team2Id);
        rounds.set(match.id, round.number);
    }
    return rounds;
}

function csvCalendarLabel(match, round) {
    if (match.id === 'ko-final' || /^grande finale$/i.test(match.stage || '')) return 'Grande finale';
    if (match.id === 'ko-bronze') return 'Match pour la 3e place';
    const place = csvPlacementStart(match);
    if (place) return `Classement · ${place}e–${place + 1}e places`;
    const stage = round ? `Journée ${round}` : match.stage || 'Match';
    if (match.group === 'Tournoi Consolante') return /consolante/i.test(stage) ? stage : `Consolante · ${stage}`;
    return round || /^Poule\s/i.test(match.group || '') ? `${match.group} · ${stage}` : stage;
}

function CsvSpectatorWelcome({ day, dates, events, activeId, isLoading, offline,
    onChooseDay, onChooseCategory, onOpen, onRefresh, refreshing, records, fields, readyRecords, section = "home", children, demoFinals }) {
    const available = !isLoading && events.length > 0;
    const active = events.find(e => e.id === activeId) || events[0] || null;
    const rec = active && records ? records[active.id] : null;
    const config = rec && rec.config || {};
    const teams = rec && Array.isArray(rec.teams) ? rec.teams : [];
    const matches = rec && Array.isArray(rec.matches) ? rec.matches : [];
    const recordReady = active && ((readyRecords && readyRecords[active.id]) || (offline && rec));
    const canShow = !!(available && active && rec && recordReady);
    const showDemo = section === 'finals' && demoFinals;
    return React.createElement('main',{className:'csv-v74-welcome',role:'main','aria-label':'Accueil CSV Spectateur'},
        React.createElement('div',{className:'csv-v74-welcome-inner'},
            React.createElement('header',{className:'csv-v74-welcome-header'},
                React.createElement('div',{className:'csv-v74-welcome-brand'},
                    React.createElement(ClubLogo,{className:'csv-v74-header-logo'}),
                    React.createElement('div',null,
                        React.createElement('small',null,'CLUB SPORTIF LA VERPILLIÈRE · 1939'),
                        React.createElement('h1',null,'TOURNOI'))),
                React.createElement('div',{className:'csv-v74-spectator-logos',role:'group','aria-label':'Logos institutionnels'},
                    React.createElement('span',{className:'csv-v74-town-logo csv-town-wordmark'},
                        React.createElement('img',{src:'./assets/logos-tv/mairie.png',alt:'Ville de La Verpillière'})),
                    React.createElement('img',{src:'./assets/logos-tv/fff.png',alt:'Fédération française de football (FFF)'}),
                    React.createElement('img',{src:'./assets/logos-tv/district.webp',alt:'District de Lyon et du Rhône de football'})),
                React.createElement('div',{className:'csv-v74-welcome-choices'},
                React.createElement('div',null,
                    React.createElement('strong',null,'📅 JOURNÉE DU TOURNOI'),
                    dates.length>1 ? React.createElement('select',{value:day||'',onChange:e=>onChooseDay(e.target.value),'aria-label':'Choisir la journée'},
                        dates.map(d=>React.createElement('option',{key:d,value:d},csvReadableDay(d)))):
                        React.createElement('span',null,day?csvReadableDay(day):'Programme à venir')),
                React.createElement('div',{className:'csv-v74-category-pills'},
                    (!isLoading ? events : []).map(e=>React.createElement('button',{type:'button',key:e.id,
                        'aria-pressed':e.id===activeId,onClick:()=>onChooseCategory(e.id),
                        className:e.id===activeId?'csv-v74-category-active':''},e.category))))),
            React.createElement('nav',{className:'csv-v74-quicknav','aria-label':'Navigation rapide'},
                [['🏠 Accueil','home'],['⭐ Mon équipe','team'],['📅 Calendrier','program'],
                  ['📊 Classements','standings'],['🏆 Phases finales','finals']]
                    .map(([label,action])=>React.createElement('button',{
                        key:label,type:'button',disabled:action!=='home'&&!canShow&&!(action==='finals'&&demoFinals),
                        className:action===section?'csv-v74-active':'',
                        'aria-current':action===section?'page':undefined,
                        onClick:()=>{ onOpen(action); window.scrollTo(0, 0); }},
                        React.createElement('span',{'aria-hidden':true},label.split(' ')[0]),
                        ' ', React.createElement('span',null,label.slice(label.indexOf(' ')+1))))),
            offline&&React.createElement('p',{className:'csv-v74-welcome-status'},'📴 Programme hors ligne : dernières informations enregistrées sur cet appareil.'),
            showDemo ? React.createElement(CsvFinalsExample) : canShow && (section === "home" || children) ? (section !== "home" ? children : React.createElement(CsvVisualHome,{
                tournament:active,matches,teams,fields:fields||[],config,
                onNavigate:()=>onOpen('program'),onChooseTeam:()=>onOpen('team')})) :
                React.createElement('div',{className:'csv-v74-panel'},
                    React.createElement('h2',null, isLoading ? '⏳ Synchronisation du programme…' :
                        available ? '⏳ Chargement des rencontres officielles…' : 'Aucune journée publiée pour le moment'),
                    React.createElement('p',null, isLoading || available ?
                        'Les matchs et catégories apparaîtront dès que les données seront disponibles.' :
                        'Le programme sera disponible après publication par les organisateurs.'),
                    React.createElement('button',{type:'button',className:'csv-v74-link',disabled:refreshing,onClick:onRefresh},
                        refreshing?'Actualisation…':'↻ Actualiser le programme'))
        ));
}

function MultiTournamentShell() {
    var _a, _b, _c, _d;
    const params = new URLSearchParams(window.location.search);
    const urlTournament = params.get('tournament');
    // V6.9 : aucune session PIN locale ne peut ouvrir l'espace organisateur.
    // Firebase Authentication (compte e-mail vérifié) est obligatoire.
    const [hubIsEditor, setHubIsEditor] = useState(false);
    const isViewer = !hubIsEditor;
    // Un lien organisateur ouvre la demande de code PIN, y compris sur iPhone.
    // L'URL seule ne confère jamais les droits d'édition.
    const [organizerLinkPending, setOrganizerLinkPending] = useState(() => CSV_HOME_MODE !== 'spectator' && (CSV_HOME_MODE === 'organizer' || params.get('role') === 'editor'));
    const acknowledgeOrganizerLink = useCallback(() => setOrganizerLinkPending(false), []);
    const onRoleChange = useCallback(role => {
        // Do not let a role toggle inside the public installed app switch its workspace.
        if (CSV_HOME_MODE === 'spectator' && role === 'editor')
            return;
        const isEditor = role === 'editor';
        if (isEditor) {
            const account = typeof firebase !== 'undefined' && firebase.apps.length ? firebase.auth().currentUser : null;
            if (!csvIsApprovedOrganizer(account)) {
                // Aucun PIN, URL ou sessionStorage ne peut donner le rôle éditable.
                setHubMessage('Compte Firebase organisateur non autorisé. Vérifie la connexion et les droits.');
                return;
            }
        }
        setHubIsEditor(isEditor);
        if (isEditor)
            setOrganizerLinkPending(false);
        // Le stockage de session ne constitue jamais une autorisation Firebase.
        try {
            sessionStorage.setItem('cslv_editor_session_v1', isEditor ? '1' : '0');
        }
        catch (e) { }
        // Sur une tablette partagée, repasser spectateur retire aussi la
        // session Firebase e-mail qui autorisait les écritures.
        if (!isEditor && typeof firebase !== 'undefined' && firebase.apps.length) {
            const auth = firebase.auth();
            if (auth.currentUser && !auth.currentUser.isAnonymous)
                auth.signOut().then(() => auth.signInAnonymously()).catch(e => console.warn('Déconnexion Firebase', e));
        }
        // Important : un ancien ?role=viewer ne doit pas annuler le code PIN
        // quand on change de catégorie, passe au planning ou recharge la page.
        const nextParams = new URLSearchParams(window.location.search);
        if (isEditor)
            nextParams.delete('role');
        else
            nextParams.set('role', 'viewer');
        const search = nextParams.toString();
        window.history.replaceState({}, '', window.location.pathname + (search ? '?' + search : '') + window.location.hash);
    }, []);
    useEffect(() => {
        if (CSV_HOME_MODE === 'spectator' || typeof firebase === 'undefined') return;
        // Initialiser explicitement l'app pour détecter une session Firebase déjà présente.
        // L'effet de synchronisation du catalogue peut démarrer après cet observateur.
        if (!firebase.apps.length) {
            try { firebase.initializeApp(loadCloudConfig()); csvConnectLocalEmulators(); } catch (e) { console.warn('Initialisation Firebase', e); }
        }
        if (!firebase.apps.length) return;
        csvConnectLocalEmulators();
      let csvOrganizerDocUnsubscribe = null;
      const unsubscribe = firebase.auth().onAuthStateChanged(async user => {
            if (csvOrganizerDocUnsubscribe) { csvOrganizerDocUnsubscribe(); csvOrganizerDocUnsubscribe = null; }
            if (!user || user.isAnonymous) { csvAuthorizedOrganizerUIDs.clear(); setHubIsEditor(false); return; }
            try {
                await user.reload();
                await user.getIdToken(true);
                const authorized = await csvCheckOrganizerAccess(user);
                if (firebase.auth().currentUser !== user) return;
                if (authorized) {
                    onRoleChange('editor');
                    if (user.uid !== CSV_APPROVED_ORGANIZER_UID) {
                        csvOrganizerDocUnsubscribe = firebase.firestore().collection('organizers').doc(user.uid)
                          .onSnapshot(snap => {
                              const d = snap.exists ? snap.data() : null;
                              if (!d || d.active !== true || d.role !== 'editor' || d.email !== user.email) {
                                  csvAuthorizedOrganizerUIDs.delete(user.uid);
                                  setHubIsEditor(false);
                              }
                          }, err => {
                              csvAuthorizedOrganizerUIDs.delete(user.uid);
                              setHubIsEditor(false);
                              console.warn('Suivi des droits perdu', err.code || err.message);
                          });
                    }
                } else setHubIsEditor(false);
            } catch (e) { setHubIsEditor(false); console.warn('Session organisateur à revalider', e); }
        });
        return () => { unsubscribe(); if (csvOrganizerDocUnsubscribe) csvOrganizerDocUnsubscribe(); };
    }, [onRoleChange]);
    const [catalog, setCatalog] = useState(() => cleanCategories(readLocalJson('cslv_multi_catalog_v1', initialTournaments())));
    const [selectedId, setSelectedId] = useState(() => urlTournament || readLocalJson('cslv_last_tournament_v1', 'principal'));
    // Les QR spectateurs portant ?day= restent verrouillés sur cette seule date.
    // L'adresse générale du site, elle, laisse choisir une journée PUBLIÉE.
    const [viewerDayChoice, setViewerDayChoice] = useState(null);
    const embeddedSpectator = CSV_HOME_MODE === 'spectator';
    const demoFinals = window.CSV_PRIVATE_PREVIEW === true && params.get('demo') === 'finales';
    const [spectatorSection, setSpectatorSection] = useState(() =>
        demoFinals ? 'finals' : params.has('day') || params.has('tournament') ? 'program' : 'home');
    const lockedViewerDay = csvValidDay(params.get('day')) ? params.get('day') : null;
    const publishedDays = [...new Set(catalog.filter(e => csvDayIsPublished(catalog, e.date)).map(e => e.date))].sort();
    const loginTargetDay = organizerLinkPending && !hubIsEditor
        ? (_a = catalog.find(e => e.id === selectedId)) === null || _a === void 0 ? void 0 : _a.date : null;
    const viewerDay = lockedViewerDay || (viewerDayChoice && publishedDays.includes(viewerDayChoice) ? viewerDayChoice :
        csvPublicDay(catalog, loginTargetDay, params.has('tournament') ? selectedId : null));
    const publicEvents = csvDayIsPublished(catalog, viewerDay)
        ? catalog.filter(e => e.date === viewerDay && e.published !== false) : [];
    const accessibleEvents = hubIsEditor ? catalog : publicEvents;
    const [page, setPage] = useState('tournoi');
    // Navigation organisateur commune aux écrans Tournoi, Saisie et Planning.
    const [workspaceTab, setWorkspaceTab] = useState('dashboard');
    const [adminToolsOpen, setAdminToolsOpen] = useState(false);
    const [shellMoreOpen, setShellMoreOpen] = useState(false);
    const openWorkspacePage = (nextPage) => {
        setPage(nextPage);
        setShellMoreOpen(false);
        setAdminToolsOpen(false);
        if (nextPage !== 'tournoi') {
            setShowCreate(false);
            setEditingEvent(null);
        }
        if (nextPage !== 'tournoi')
            setDateFilter((current === null || current === void 0 ? void 0 : current.date) || TODAY_LOCAL());
        try {
            window.scrollTo({ top: 0, behavior: 'smooth' });
        }
        catch (e) { }
    };
    const openWorkspaceTab = tab => {
        setWorkspaceTab(tab);
        setPage('tournoi');
        setShellMoreOpen(false);
        try {
            window.scrollTo({ top: 0, behavior: 'smooth' });
        }
        catch (e) { }
    };
    const [sharedFields, setSharedFields] = useState(() => readLocalJson('cslv_shared_fields_v1', readLocalJson('cslv_fields', DEFAULT_FIELDS)));
    const [loadedDocs, setLoadedDocs] = useState({});
    const catalogHasFields = useRef(false);
    const [records, setRecords] = useState(() => ({ principal: {
            config: readLocalJson('cslv_config', {}),
            matches: readLocalJson('cslv_matches', []),
            teams: readLocalJson('cslv_teams', []), auditLog: readLocalJson(csvHistoryKey('principal'), [])
        } }));
    const [hubStatus, setHubStatus] = useState('local');
    const [netOnline, setNetOnline] = useState(() => navigator.onLine !== false);
    const [cloudFromCache, setCloudFromCache] = useState(false);
    const [catalogSynced, setCatalogSynced] = useState(false);
    const catalogServerSeen = useRef(false);
    const [catalogRefreshing, setCatalogRefreshing] = useState(false);
    const [catalogRefreshMessage, setCatalogRefreshMessage] = useState('');
    const refreshInFlight = useRef(false);
    const [offlineReady, setOfflineReady] = useState(() => csvTrustedOffline());
    const [shortLimit, setShortLimit] = useState(25);
    const [longLimit, setLongLimit] = useState(85);
    const [reportMode, setReportMode] = useState('field');
    const [reportCategory, setReportCategory] = useState('all');
    const [reportField, setReportField] = useState('all');
    useEffect(() => {
        const online = () => setNetOnline(true), offline = () => setNetOnline(false);
        window.addEventListener('online', online);
        window.addEventListener('offline', offline);
        return () => { window.removeEventListener('online', online); window.removeEventListener('offline', offline); };
    }, []);
    useEffect(() => {
        if (!('serviceWorker' in navigator))
            return;
        navigator.serviceWorker.register('./sw.js').catch(err => console.warn('Mode hors connexion non installé :', err));
    }, []);
    const [hubMessage, setHubMessage] = useState('');
    const [showBackupPanel, setShowBackupPanel] = useState(false);
    const [backupCandidate, setBackupCandidate] = useState(null);
    const [backupNotice, setBackupNotice] = useState('');
    const [backupWorking, setBackupWorking] = useState(false);
    const [showCreate, setShowCreate] = useState(false);
    const [editingEvent, setEditingEvent] = useState(null);
    const [categoryInput, setCategoryInput] = useState('U11');
    const [titleInput, setTitleInput] = useState('Tournoi U11');
    const [dateInput, setDateInput] = useState(() => TODAY_LOCAL());
    const [dateFilter, setDateFilter] = useState(() => TODAY_LOCAL());
    const [repairPreview, setRepairPreview] = useState(null);
    const [delayFrom, setDelayFrom] = useState('11:00');
    const [delayMinutes, setDelayMinutes] = useState(15);
    const [delayField, setDelayField] = useState('all');
    const [delayPreview, setDelayPreview] = useState(null);
    const [restPreview, setRestPreview] = useState(null);
    const [restNotice, setRestNotice] = useState('');
    const [delayNotice, setDelayNotice] = useState('');
    const [delayWorking, setDelayWorking] = useState(false);
    const [historyNotice, setHistoryNotice] = useState('');
    const [historyWorking, setHistoryWorking] = useState(false);
    const [historyOpen, setHistoryOpen] = useState(false);
    const [alternateFirst, setAlternateFirst] = useState('');
    const [alternateMode, setAlternateMode] = useState('waves');
    const [alternateSecond, setAlternateSecond] = useState('');
    const [alternatePreview, setAlternatePreview] = useState(null);
    const [alternateNotice, setAlternateNotice] = useState('');
    const [resetEpoch, setResetEpoch] = useState(0);
    const [repairNotice, setRepairNotice] = useState('');
    const [manualPlanningEdit, setManualPlanningEdit] = useState(null);
    const dbRef = useRef(null);
    const catalogRef = useRef(catalog);
    const hubCloudRef = useRef('local');
    useEffect(() => { catalogRef.current = catalog; }, [catalog]);
    useEffect(() => { hubCloudRef.current = hubStatus; }, [hubStatus]);
    useEffect(() => { localStorage.setItem('cslv_multi_catalog_v1', JSON.stringify(catalog)); }, [catalog]);
    useEffect(() => { localStorage.setItem('cslv_shared_fields_v1', JSON.stringify(sharedFields)); }, [sharedFields]);
    // Synchronise le catalogue, mais ne touche jamais au document historique.
    useEffect(() => {
        const conf = loadCloudConfig();
        if (!conf || !conf.apiKey || !conf.projectId) {
            setHubStatus('local');
            return;
        }
        let unsubscribe = null;
        let cancelled = false;
        setHubStatus('loading');
        (async () => {
            try {
                if (!firebase.apps.length) {
                    firebase.initializeApp(conf);
                }
                csvConnectLocalEmulators();
                const db = firebase.firestore();
                dbRef.current = db;
                if (csvTrustedOffline()) {
                    try {
                        await db.enablePersistence({ synchronizeTabs: true });
                    }
                    catch (error) {
                        console.warn('Cache Firestore indisponible :', error.code || error.message);
                    }
                }
                try {
                    await csvEnsureFirebaseAuth();
                }
                catch (e) { }
                if (cancelled)
                    return;
                unsubscribe = db.collection('tournaments').doc('cslv_multi_catalog_v1').onSnapshot({ includeMetadataChanges: true }, doc => {
                    var _a;
                    if (cancelled)
                        return;
                    const fromCache = Boolean((_a = doc.metadata) === null || _a === void 0 ? void 0 : _a.fromCache);
                    setCloudFromCache(fromCache);
                    // Une ancienne notification du cache Safari ne doit pas effacer
                    // un catalogue déjà lu et confirmé par le serveur.
                    if (doc.exists && (!fromCache || !catalogServerSeen.current)) {
                        const data = doc.data();
                        if (Array.isArray(data.events))
                            setCatalog(cleanCategories(data.events));
                        if (Array.isArray(data.fields) && data.fields.length) {
                            catalogHasFields.current = true;
                            setSharedFields(data.fields);
                        }
                    }
                    if (!fromCache) {
                        catalogServerSeen.current = true;
                        setCatalogSynced(true);
                        setHubMessage('');
                    }
                    setHubStatus('online');
                }, err => { setHubStatus('error'); setHubMessage('Catalogue non synchronisé : ' + err.message); });
            }
            catch (err) {
                setHubStatus('error');
                setHubMessage('Cloud indisponible : ' + err.message);
            }
        })();
        return () => { cancelled = true; if (unsubscribe)
            unsubscribe(); };
    }, []);
    // V6.1 — Après une journée masquée puis republiée, Safari/iPad peut
    // conserver un catalogue Firestore en cache. Forcer une lecture serveur
    // lorsque l'app revient au premier plan et sur demande du spectateur.
    // Un échec réseau n'efface JAMAIS le dernier programme local.
    const refreshServerCatalog = useCallback(async (options = {}) => {
        const manual = Boolean(options.manual);
        if (refreshInFlight.current) {
            if (manual)
                setCatalogRefreshMessage('Actualisation déjà en cours…');
            return false;
        }
        if (navigator.onLine === false) {
            if (manual)
                setCatalogRefreshMessage('⚠ Pas de connexion Internet. Le programme affiché reste celui de la dernière consultation.');
            return false;
        }
        refreshInFlight.current = true;
        if (manual) {
            setCatalogRefreshing(true);
            setCatalogRefreshMessage('⏳ Recherche des journées publiées…');
        }
        try {
            // Le premier appui peut survenir avant le montage de l'abonnement Firestore.
            // Ne pas simplement ignorer l'action : initialiser alors le client.
            let db = dbRef.current;
            if (!db) {
                const conf = loadCloudConfig();
                if (!(conf === null || conf === void 0 ? void 0 : conf.apiKey) || !(conf === null || conf === void 0 ? void 0 : conf.projectId))
                    throw new Error('Configuration Firebase absente.');
                if (!firebase.apps.length) {
            firebase.initializeApp(conf);
          }
          csvConnectLocalEmulators();
          db = firebase.firestore();
                dbRef.current = db;
                await csvEnsureFirebaseAuth();
            }
            const snap = await db.collection('tournaments')
                .doc('cslv_multi_catalog_v1').get({ source: 'server' });
            if (!snap.exists)
                throw new Error('Le catalogue des tournois est absent sur Firebase.');
            const data = snap.data() || {};
            if (!Array.isArray(data.events))
                throw new Error('Le catalogue Firebase ne contient pas de liste de catégories.');
            const fresh = cleanCategories(data.events);
            catalogRef.current = fresh;
            setCatalog(fresh);
            try {
                localStorage.setItem('cslv_multi_catalog_v1', JSON.stringify(fresh));
            }
            catch (e) { }
            if (Array.isArray(data.fields) && data.fields.length) {
                catalogHasFields.current = true;
                setSharedFields(data.fields);
            }
            catalogServerSeen.current = true;
            setCloudFromCache(false);
            setCatalogSynced(true);
            setHubStatus('online');
            setHubMessage('');
            if (manual) {
                const published = [...new Set(fresh.filter(e => csvDayIsPublished(fresh, e.date)).map(e => e.date))];
                const stamp = new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
                setCatalogRefreshMessage(published.length
                    ? `✅ Actualisé à ${stamp} · ${published.length} journée(s) publiée(s) · ${fresh.filter(e => e.published !== false).length} catégorie(s) visible(s).`
                    : `ℹ Actualisé à ${stamp} · Aucune journée publiée pour le moment.`);
            }
            return true;
        }
        catch (error) {
            const detail = (error === null || error === void 0 ? void 0 : error.code) === 'permission-denied'
                ? 'Lecture refusée par les règles Firebase pour ce spectateur. Vérifie les autorisations Firestore.'
                : ((error === null || error === void 0 ? void 0 : error.message) || String(error));
            if (manual)
                setCatalogRefreshMessage('⚠ Actualisation impossible. Vérifie ta connexion ou contacte l’organisateur si le problème persiste.');
            else
                setHubMessage('Actualisation des journées indisponible : ' + detail);
            return false;
        }
        finally {
            refreshInFlight.current = false;
            if (manual)
                setCatalogRefreshing(false);
        }
    }, []);
    useEffect(() => {
        const onResume = () => { if (document.visibilityState !== 'hidden')
            void refreshServerCatalog(); };
        const onConnect = () => void refreshServerCatalog();
        window.addEventListener('pageshow', onResume);
        window.addEventListener('focus', onResume);
        window.addEventListener('online', onConnect);
        document.addEventListener('visibilitychange', onResume);
        return () => {
            window.removeEventListener('pageshow', onResume);
            window.removeEventListener('focus', onResume);
            window.removeEventListener('online', onConnect);
            document.removeEventListener('visibilitychange', onResume);
        };
    }, [refreshServerCatalog]);
    // Écoute les calendriers de toutes les catégories pour le planning commun.
    useEffect(() => {
        if (hubStatus !== 'online' || !dbRef.current)
            return;
        let cancelled = false;
        const unsubs = accessibleEvents.map(event => dbRef.current.collection('tournaments').doc(tournamentDocId(event.id))
            .onSnapshot(snap => {
            if (cancelled)
                return;
            setLoadedDocs(old => ({ ...old, [event.id]: true }));
            if (snap.exists) {
                const data = snap.data();
                if (event.id === 'principal' && !catalogHasFields.current && Array.isArray(data.fields) && data.fields.length) {
                    setSharedFields(data.fields);
                }
                // Les vues « Mon équipe » et « Matchs » relisent le stockage local au montage.
                // Écrire aussi le snapshot évite d'afficher un ancien calendrier après la saisie du jour.
                try {
                    for (const [kind, value] of [['config', csvCleanPublicConfig(data.config)], ['teams', data.teams || []], ['matches', data.matches || []]])
                        localStorage.setItem(tournamentStorageKey(event.id, kind), JSON.stringify(value));
                }
                catch (e) {
                    console.warn('Cache planning', e);
                }
                const auditLog = Array.isArray(data.auditLog) ? data.auditLog : [];
                try {
                    localStorage.setItem(csvHistoryKey(event.id), JSON.stringify(auditLog.slice(-150)));
                }
                catch (e) { }
                setRecords(old => ({ ...old, [event.id]: { config: csvCleanPublicConfig(data.config), teams: data.teams || [], matches: data.matches || [], auditLog } }));
            }
            else {
                setRecords(old => ({ ...old, [event.id]: old[event.id] || {
                        config: csvCleanPublicConfig(readLocalJson(tournamentStorageKey(event.id, 'config'), {})),
                        matches: readLocalJson(tournamentStorageKey(event.id, 'matches'), []),
                        teams: readLocalJson(tournamentStorageKey(event.id, 'teams'), []),
                        auditLog: readLocalJson(csvHistoryKey(event.id), [])
                    } }));
            }
        }, err => { setHubMessage('Planning partiellement indisponible : ' + err.message); setHubStatus('error'); }));
        return () => { cancelled = true; unsubs.forEach(u => u()); };
    }, [hubStatus, hubIsEditor, viewerDay, catalog.map(e => e.id + ':' + e.date + ':' + e.published).join('|')]);
    const localRecord = id => ({
        config: csvCleanPublicConfig(readLocalJson(tournamentStorageKey(id, 'config'), {})),
        teams: readLocalJson(tournamentStorageKey(id, 'teams'), []),
        matches: readLocalJson(tournamentStorageKey(id, 'matches'), []),
        auditLog: readLocalJson(csvHistoryKey(id), [])
    });
    const updateRecord = useCallback((id, data) => {
        // Ces événements viennent des actions locales du tournoi. Les snapshots
        // Firebase restent la référence pour toutes les écritures à distance.
        setRecords(old => { var _a; return ({ ...old, [id]: { ...data, config: csvCleanPublicConfig(data.config), auditLog: data.auditLog || ((_a = old[id]) === null || _a === void 0 ? void 0 : _a.auditLog) || readLocalJson(csvHistoryKey(id), []) } }); });
    }, []);
    const persistCatalog = async (next, fieldsOverride = null) => {
        setCatalog(next);
        localStorage.setItem('cslv_multi_catalog_v1', JSON.stringify(next));
        if (dbRef.current && hubCloudRef.current === 'online') {
            try {
                await dbRef.current.collection('tournaments').doc('cslv_multi_catalog_v1')
                    .set({ events: next, fields: fieldsOverride || sharedFields, updatedAt: new Date().toISOString() }, { merge: true });
            }
            catch (err) {
                setHubMessage('Liste modifiée sur cet appareil, mais non synchronisée : ' + err.message);
            }
        }
    };
    const updateSharedFields = useCallback(next => {
        setSharedFields(next);
        localStorage.setItem('cslv_shared_fields_v1', JSON.stringify(next));
        if (dbRef.current && hubCloudRef.current === 'online') {
            dbRef.current.collection('tournaments').doc('cslv_multi_catalog_v1')
                .set({ fields: next, updatedAt: new Date().toISOString() }, { merge: true })
                .catch(err => setHubMessage('Terrains non synchronisés : ' + err.message));
        }
    }, []);
    // Sauvegarde totale : ne jamais prétendre exporter un cloud complet si
    // l'un des documents de tournoi n'a pas été chargé.
    const cloudBackupReady = hubStatus === 'online' && catalog.every(e => loadedDocs[e.id]);
    const exportFullBackup = () => {
        if (isViewer)
            return;
        if (hubStatus === 'loading' || hubStatus === 'error' || (hubStatus === 'online' && !cloudBackupReady)) {
            setBackupNotice('Impossible d’exporter un ensemble fiable : attends que tous les tournois soient synchronisés.');
            return;
        }
        const allRecords = Object.create(null);
        for (const event of catalog) {
            const record = records[event.id] || localRecord(event.id);
            allRecords[event.id] = { config: csvCleanPublicConfig(record.config), teams: record.teams || [], matches: record.matches || [],
                auditLog: record.auditLog || readLocalJson(csvHistoryKey(event.id), []) };
        }
        const doc = { format: CSV_BACKUP_FORMAT, version: CSV_BACKUP_VERSION,
            appVersion: CSV_APP_VERSION, exportedAt: new Date().toISOString(),
            catalog, fields: sharedFields, records: allRecords };
        try {
            verifyCsvBackup(doc);
            const blob = new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = 'tournoi-csv-sauvegarde-' + TODAY_LOCAL() + '.json';
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1500);
            setBackupNotice('Fichier de sauvegarde préparé : conserve-le dans un lieu sûr. Protège ce fichier : il peut contenir des données personnelles.' + (hubStatus === 'local' ? ' ATTENTION : sans Firebase, seuls les fichiers présents dans cet appareil ont pu être exportés.' : ''));
        }
        catch (err) {
            setBackupNotice('Sauvegarde impossible : ' + (err.message || String(err)));
        }
    };
    const importBackupFile = async (file) => {
        setBackupCandidate(null);
        if (!file)
            return;
        try {
            if (file.size > 25 * 1024 * 1024)
                throw new Error('Fichier trop volumineux (limite 25 Mo).');
            const value = verifyCsvBackup(JSON.parse(await file.text()));
            const matchCount = value.catalog.reduce((n, e) => n + value.records[e.id].matches.length, 0);
            const teamCount = value.catalog.reduce((n, e) => n + value.records[e.id].teams.length, 0);
            setBackupCandidate(value);
            setBackupNotice('Fichier valide : ' + value.catalog.length + ' tournoi(s), ' + teamCount +
                ' équipe(s), ' + matchCount + ' rencontre(s). Vérifie les informations avant restauration.');
        }
        catch (err) {
            setBackupNotice('Fichier refusé : ' + (err.message || String(err)));
        }
    };
    const restoreFullBackup = async () => {
        var _a;
        if (isViewer || !backupCandidate || backupWorking)
            return;
        if (hubStatus !== 'online' || !dbRef.current || !cloudBackupReady) {
            setBackupNotice('Restauration bloquée : Firebase et tous les tournois doivent être synchronisés.');
            return;
        }
        if (backupCandidate.catalog.length + catalog.length + 1 > 450) {
            setBackupNotice('Trop de catégories pour une restauration atomique : contacte un administrateur.');
            return;
        }
        const verified = verifyCsvBackup(backupCandidate);
        if (window.prompt('Cette opération REMPLACE les catégories, terrains, équipes et résultats.\nTape RESTAURER pour confirmer :') !== 'RESTAURER')
            return;
        if (!window.confirm('Dernière confirmation : remplacer toutes les données de tous les tournois sur Firebase ?'))
            return;
        setBackupWorking(true);
        setBackupNotice('Restauration des tournois en cours…');
        try {
            // Un seul lot Firebase garantit que le catalogue et les données
            // basculent ensemble (ou que rien ne soit modifié en cas d’erreur).
            const batch = dbRef.current.batch();
            const collection = dbRef.current.collection('tournaments');
            const future = new Set(verified.catalog.map(e => e.id));
            for (const oldEvent of catalog) {
                if (!future.has(oldEvent.id))
                    batch.delete(collection.doc(tournamentDocId(oldEvent.id)));
            }
            for (const event of verified.catalog) {
                batch.set(collection.doc(tournamentDocId(event.id)), {
                    ...verified.records[event.id], fields: verified.fields,
                    updatedAt: new Date().toISOString()
                });
            }
            batch.set(collection.doc('cslv_multi_catalog_v1'), {
                events: verified.catalog, fields: verified.fields,
                updatedAt: new Date().toISOString()
            }, { merge: true });
            await batch.commit();
            // Le cache local n'est changé qu'après une écriture Firebase réussie.
            for (const previous of catalog) {
                if (!future.has(previous.id)) {
                    for (const kind of ['config', 'teams', 'matches'])
                        localStorage.removeItem(tournamentStorageKey(previous.id, kind));
                    localStorage.removeItem(csvHistoryKey(previous.id));
                }
            }
            for (const event of verified.catalog) {
                for (const kind of ['config', 'teams', 'matches'])
                    localStorage.setItem(tournamentStorageKey(event.id, kind), JSON.stringify(verified.records[event.id][kind]));
                localStorage.setItem(csvHistoryKey(event.id), JSON.stringify(verified.records[event.id].auditLog || []));
            }
            localStorage.setItem('cslv_multi_catalog_v1', JSON.stringify(verified.catalog));
            localStorage.setItem('cslv_shared_fields_v1', JSON.stringify(verified.fields));
            setCatalog(verified.catalog);
            setSharedFields(verified.fields);
            setRecords(verified.records);
            setLoadedDocs(Object.fromEntries(verified.catalog.map(e => [e.id, true])));
            setSelectedId(((_a = verified.catalog.find(e => e.id === selectedId)) === null || _a === void 0 ? void 0 : _a.id) || 'principal');
            setDateFilter(verified.catalog[0].date);
            setPage('tournoi');
            setEditingEvent(null);
            setShowCreate(false);
            setResetEpoch(x => x + 1);
            setBackupCandidate(null);
            setBackupNotice('Restauration terminée sur Firebase et sur cet appareil. Vérifie tes calendriers.');
        }
        catch (err) {
            setBackupNotice('Aucune restauration appliquée : ' + (err.message || String(err)));
        }
        finally {
            setBackupWorking(false);
        }
    };
    const current = accessibleEvents.find(e => e.id === selectedId) || accessibleEvents[0] || null;
    const selectTournament = id => {
        const target = accessibleEvents.find(e => e.id === id);
        if (!target)
            return; // un spectateur ne peut pas sortir de la journée publiée
        setSelectedId(id);
        setPage('tournoi');
        setShellMoreOpen(false);
        // Une action de l'accueil spectateur n'est pas une navigation entre catégories.
        // Sinon son effet réapplique « Matchs » au remontage du composant.
        setRequestedViewerAction(null);
        try {
            localStorage.setItem('cslv_last_tournament_v1', JSON.stringify(id));
        }
        catch (err) { }
        const nextParams = new URLSearchParams(window.location.search);
        nextParams.set('tournament', id);
        if (!hubIsEditor) {
            nextParams.set('role', 'viewer');
            if (lockedViewerDay)
                nextParams.set('day', lockedViewerDay);
            else
                nextParams.delete('day');
        }
        else
            nextParams.delete('day');
        const search = nextParams.toString();
        window.history.replaceState({}, '', window.location.pathname + (search ? '?' + search : '') + window.location.hash);
    };
    const selectPublicDay = date => {
        // Un lien QR daté n'autorise aucun changement de journée.
        if (lockedViewerDay || !publishedDays.includes(date))
            return;
        const event = catalog.find(e => e.date === date && e.published !== false);
        if (!event)
            return;
        setViewerDayChoice(date);
        setSelectedId(event.id);
        setPage('tournoi');
        try {
            localStorage.setItem('cslv_last_tournament_v1', JSON.stringify(event.id));
        }
        catch (e) { }
        const nextParams = new URLSearchParams(window.location.search);
        nextParams.set('tournament', event.id);
        nextParams.set('role', 'viewer');
        nextParams.delete('day');
        const search = nextParams.toString();
        window.history.replaceState({}, '', window.location.pathname + (search ? '?' + search : '') + window.location.hash);
    };
    // Entrée organisateur de secours quand toutes les journées sont masquées.
    // Le contenu du tournoi n'est pas monté avant vérification de l'accès.
    const [shellLoginOpen, setShellLoginOpen] = useState(false);
    const [shellPin, setShellPin] = useState('');
    const [shellEmail, setShellEmail] = useState('');
    const [shellPassword, setShellPassword] = useState('');
    const [shellLoginError, setShellLoginError] = useState('');
    const [shellLoginBusy, setShellLoginBusy] = useState(false);
    useEffect(() => {
        if (organizerLinkPending && !hubIsEditor && !current)
            setShellLoginOpen(true);
    }, [organizerLinkPending, hubIsEditor, current === null || current === void 0 ? void 0 : current.id]);
    const verifyShellOrganizer = async (method) => {
        var _a, _b;
        if (shellLoginBusy)
            return;
        setShellLoginBusy(true);
        setShellLoginError('');
        try {
            if (method === 'firebase') {
                if (!shellEmail.trim() || !shellPassword)
                    throw new Error('Indique l’e-mail et le mot de passe Firebase.');
                if (!firebase.apps.length)
                    firebase.initializeApp(loadCloudConfig()); csvConnectLocalEmulators();
                const result = await firebase.auth().signInWithEmailAndPassword(shellEmail.trim(), shellPassword);
                await result.user.reload();
                await result.user.getIdToken(true);
                if (!((_a = firebase.auth().currentUser) === null || _a === void 0 ? void 0 : _a.emailVerified))
                    throw new Error('Adresse e-mail Firebase non vérifiée.');
                if (!(await csvCheckOrganizerAccess(firebase.auth().currentUser)))
                    throw new Error('Ce compte Firebase n’est pas autorisé à organiser les tournois.');
            }
            else {
                throw new Error('L’accès par PIN est désactivé. Utilise ton compte Firebase organisateur.');
            }
            onRoleChange('editor');
            setShellLoginOpen(false);
            setShellPassword('');
            setShellPin('');
        }
        catch (err) {
            setShellLoginError(err.message || String(err));
        }
        finally {
            setShellLoginBusy(false);
        }
    };
    const [publicationNotice, setPublicationNotice] = useState('');
    const toggleDayPublication = async () => {
        if (!hubIsEditor || !csvHasOwnerSession() || !current)
            return;
        const date = current.date;
        const currentlyPublic = csvDayIsFullyPublished(catalog, date);
        if (hubStatus !== 'online' || !dbRef.current) {
            setPublicationNotice('Une connexion Firebase active est nécessaire pour publier ou masquer une journée.');
            return;
        }
        // Diagnostic non destructif sur toutes les catégories de la journée.
        // Ne jamais publier des créneaux contradictoires ou des données non chargées.
        if (!currentlyPublic) {
            const selected = catalog.filter(e => e.date === date);
            const missing = selected.filter(e => !loadedDocs[e.id]);
            if (missing.length) {
                setPublicationNotice('Publication bloquée : attendre le chargement complet des ' + missing.length + ' catégorie(s).');
                return;
            }
            const all = selected.flatMap(e => {
                const data = records[e.id] || {};
                const eventMatches = (data.matches || []).filter(m => m.kind !== 'reservation' && m.kind !== 'réservation');
                const reserved = (data.config && data.config.reservedSlots || []).map(m => ({ ...m, eventId: e.id, kind: 'réservation' }));
                return eventMatches.map(m => ({ ...m, eventId: e.id, kind: 'match' })).concat(reserved);
            });
            const missingSchedule = all.filter(m => m.kind === 'match' && (!m.fieldId || !m.startTime || !m.endTime)).length;
            const invalidScores = all.filter(m => m.kind === 'match' && m.status === 'finished' &&
                (!Number.isFinite(Number(m.score1)) || !Number.isFinite(Number(m.score2)) ||
                 m.score1 == null || m.score2 == null)).length;
            let conflicts = 0;
            for (let i = 0; i < all.length; i++) {
                for (let j = i + 1; j < all.length; j++) {
                    if (planningConflict(all[i], all[j])) conflicts++;
                }
            }
            if (conflicts || missingSchedule || invalidScores) {
                setPublicationNotice('⚠ Publication bloquée : ' + conflicts + ' conflit(s), ' +
                    missingSchedule + ' match(s) sans terrain/horaire, ' + invalidScores +
                    ' score(s) terminés incohérents. Corriger le planning général avant publication.');
                return;
            }
        }
        if (!window.confirm(currentlyPublic
            ? `Masquer toute la journée du ${csvReadableDay(date)} aux spectateurs ?`
            : `Vérification terminée. Publier toutes les catégories du ${csvReadableDay(date)} pour les spectateurs ?`))
            return;
        const next = catalog.map(e => e.date === date ? { ...e, published: !currentlyPublic } : e);
        try {
            await dbRef.current.collection('tournaments').doc('cslv_multi_catalog_v1')
                .set({ events: next, fields: sharedFields, updatedAt: new Date().toISOString() }, { merge: true });
            setCatalog(next);
            setPublicationNotice(currentlyPublic ? 'Journée masquée aux spectateurs.' : 'Journée publiée : les liens et QR codes de cette date sont actifs.');
        }
        catch (err) {
            setPublicationNotice('Publication non enregistrée sur Firebase : ' + (err.message || String(err)));
        }
    };
    const addTournament = async () => {
        if (isViewer)
            return;
        const cat = categoryInput.trim();
        if (!cat || !/^\d{4}-\d{2}-\d{2}$/.test(dateInput)) {
            setHubMessage('Indique une catégorie et une date.');
            return;
        }
        const id = 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
        const event = { id, category: cat.slice(0, 60), title: (titleInput.trim() || 'Tournoi ' + cat).slice(0, 120), date: dateInput,
            published: csvNewDayPublication(catalog, dateInput) };
        const defaultConfig = { name: event.title, format: 'groups_knockout', numberOfGroups: 2, customGroups: ['Poule A', 'Poule B'], autoGroups: true, hasPlayoffs: true, hasConsolation: true,
            duration: 15, breakDuration: 5, startTime: '09:00', hasLunchBreak: true, lunchStart: '12:30', lunchEnd: '13:30', pointsWin: 3, pointsDraw: 1, pointsLoss: 0, qualifiersPerGroup: 2 };
        localStorage.setItem(tournamentStorageKey(id, 'config'), JSON.stringify(defaultConfig));
        localStorage.setItem(tournamentStorageKey(id, 'teams'), '[]');
        localStorage.setItem(tournamentStorageKey(id, 'matches'), '[]');
        setRecords(old => ({ ...old, [id]: { config: csvCleanPublicConfig(defaultConfig), teams: [], matches: [] } }));
        const next = [...catalog, event];
        if (dbRef.current && hubStatus === 'online') {
            try {
                const batch = dbRef.current.batch();
                batch.set(dbRef.current.collection('tournaments').doc(tournamentDocId(id)), { config: csvCleanPublicConfig(defaultConfig), teams: [], matches: [], fields: sharedFields, updatedAt: new Date().toISOString() });
                batch.set(dbRef.current.collection('tournaments').doc('cslv_multi_catalog_v1'), { events: next, fields: sharedFields, updatedAt: new Date().toISOString() }, { merge: true });
                await batch.commit();
            }
            catch (err) {
                setHubMessage('Nouvelle catégorie créée seulement en local : ' + err.message);
            }
        }
        setCatalog(next);
        setShowCreate(false);
        selectTournament(id);
    };
    const duplicateTournament = async () => {
        if (isViewer || !editingEvent)
            return;
        const original = catalog.find(x => x.id === editingEvent.id);
        if (!original)
            return;
        if (hubStatus !== 'online' || !dbRef.current || !loadedDocs[original.id]) {
            setHubMessage('Connecte Firebase pour dupliquer le tournoi sur tous les appareils.');
            return;
        }
        const name = window.prompt('Nom de la nouvelle catégorie :', original.category + ' copie');
        if (name === null)
            return;
        const category = name.trim().slice(0, 60);
        if (!category) {
            setHubMessage('La catégorie du duplicata ne peut pas être vide.');
            return;
        }
        const dateInputCopy = window.prompt('Date du nouveau tournoi (AAAA-MM-JJ) :', original.date);
        if (dateInputCopy === null)
            return;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dateInputCopy) || Number.isNaN(new Date(dateInputCopy + 'T12:00:00').getTime())) {
            setHubMessage('Date invalide : utilise le format AAAA-MM-JJ.');
            return;
        }
        const id = 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
        const title = 'Tournoi ' + category;
        const event = { id, category, title, date: dateInputCopy, published: csvNewDayPublication(catalog, dateInputCopy) };
        const source = eventData(original);
        // Jamais de scores ni calendrier copiés : évite les conflits de terrains
        // et donne un nouveau départ à la catégorie dupliquée.
        const config = csvCleanPublicConfig(JSON.parse(JSON.stringify(source.config || {})));
        config.name = title;
        config.reservedSlots = [];
        const teams = JSON.parse(JSON.stringify(source.teams || [])).map((t, i) => ({
            ...t, id: 't-copy-' + id + '-' + i
        }));
        const copy = { config, teams, matches: [] };
        const next = [...catalog, event];
        try {
            const batch = dbRef.current.batch();
            batch.set(dbRef.current.collection('tournaments').doc(tournamentDocId(id)), {
                ...copy, fields: sharedFields, updatedAt: new Date().toISOString()
            });
            batch.set(dbRef.current.collection('tournaments').doc('cslv_multi_catalog_v1'), {
                events: next, fields: sharedFields, updatedAt: new Date().toISOString()
            }, { merge: true });
            await batch.commit();
            for (const key of ['config', 'teams', 'matches'])
                localStorage.setItem(tournamentStorageKey(id, key), JSON.stringify(copy[key]));
            setRecords(old => ({ ...old, [id]: copy }));
            setCatalog(next);
            setEditingEvent(null);
            selectTournament(id);
            setHubMessage(`Tournoi dupliqué : ${category}. Paramètres, poules et ${teams.length} équipe(s) copiés ; scores, réservations et calendrier remis à zéro.`);
        }
        catch (err) {
            setHubMessage('Duplication annulée, sans modifier le tournoi initial : ' + (err.message || String(err)));
        }
    };
    const saveEventMetadata = async () => {
        if (isViewer || !editingEvent)
            return;
        const category = String(editingEvent.category || '').trim();
        const title = String(editingEvent.title || '').trim();
        const date = editingEvent.date;
        if (!category || !title || !/^\d{4}-\d{2}-\d{2}$/.test(date || '')) {
            setHubMessage('Renseigne le nom de la catégorie, le nom du tournoi et une date valide.');
            return;
        }
        const next = catalog.map(event => event.id === editingEvent.id ?
            { ...event, category: category.slice(0, 60), title: title.slice(0, 120), date,
                published: date === event.date ? event.published !== false :
                    csvNewDayPublication(catalog.filter(x => x.id !== event.id), date) } : event);
        // Le même ID est conservé : aucune équipe, rencontre ni donnée Firebase n'est recréée.
        await persistCatalog(next);
        setDateFilter(date);
        setEditingEvent(null);
    };
    // Supprimer une catégorie à tout moment et ses données Firebase en une seule
    // opération. Le tournoi historique « principal » est vidé, puis recréé
    // vide à sa place afin de conserver le fonctionnement de l'application.
    const deleteFinishedTournament = async () => {
        var _a;
        if (isViewer || !editingEvent)
            return;
        const event = catalog.find(x => x.id === editingEvent.id);
        if (!event)
            return;
        const data = eventData(event);
        if (hubStatus !== 'online' || !dbRef.current || !loadedDocs[event.id]) {
            setHubMessage('Suppression disponible uniquement quand Firebase est synchronisé, pour éviter un tournoi qui réapparaît sur un autre appareil.');
            return;
        }
        const word = window.prompt(`Suppression définitive de « ${event.category} » (${event.date}).\nToutes les équipes, matchs, scores, poules, statistiques et réservations seront perdus, même si le tournoi est en cours.\nTape SUPPRIMER pour confirmer :`);
        if (word !== 'SUPPRIMER')
            return;
        if (!window.confirm(event.id === 'principal'
            ? 'Dernière confirmation : vider entièrement le tournoi principal ? Un tournoi principal vide sera conservé.'
            : 'Dernière confirmation : supprimer définitivement ce tournoi, y compris de Firebase ?'))
            return;
        const principal = event.id === 'principal';
        const nextEvent = { id: 'principal', category: 'Principal', title: 'Nouveau tournoi', date: TODAY_LOCAL(),
            published: csvNewDayPublication(catalog.filter(e => e.id !== 'principal'), TODAY_LOCAL()) };
        const next = principal ? catalog.map(x => x.id === 'principal' ? nextEvent : x) : catalog.filter(x => x.id !== event.id);
        const emptyData = { config: { ...data.config, name: 'Nouveau tournoi CS La Verpillière', reservedSlots: [] }, teams: [], matches: [] };
        try {
            const batch = dbRef.current.batch();
            const ref = dbRef.current.collection('tournaments').doc(tournamentDocId(event.id));
            if (principal)
                batch.set(ref, { ...emptyData, fields: sharedFields, updatedAt: new Date().toISOString() });
            else
                batch.delete(ref);
            batch.set(dbRef.current.collection('tournaments').doc('cslv_multi_catalog_v1'), { events: next, fields: sharedFields, updatedAt: new Date().toISOString() }, { merge: true });
            await batch.commit();
            for (const kind of ['config', 'teams', 'matches']) {
                const key = tournamentStorageKey(event.id, kind);
                if (principal)
                    localStorage.setItem(key, JSON.stringify(emptyData[kind]));
                else
                    localStorage.removeItem(key);
            }
            setCatalog(next);
            localStorage.setItem('cslv_multi_catalog_v1', JSON.stringify(next));
            setRecords(old => {
                const updated = { ...old };
                if (principal)
                    updated.principal = emptyData;
                else
                    delete updated[event.id];
                return updated;
            });
            setEditingEvent(null);
            setResetEpoch(x => x + 1);
            if (!principal)
                selectTournament(((_a = next[0]) === null || _a === void 0 ? void 0 : _a.id) || 'principal');
            setHubMessage(principal ? 'Tournoi principal terminé vidé. Le nouvel espace est prêt.' : 'Tournoi supprimé de cette application et de Firebase.');
        }
        catch (err) {
            setHubMessage('Suppression annulée : ' + (err.message || String(err)));
        }
    };
    const updateEventDate = (eventId, date) => {
        if (isViewer || !/^\d{4}-\d{2}-\d{2}$/.test(date))
            return;
        persistCatalog(catalog.map(e => e.id === eventId ? { ...e, date,
            published: date === e.date ? e.published !== false : csvNewDayPublication(catalog.filter(x => x.id !== e.id), date) } : e));
    };
    // Sauvegarde ciblée : chaque match est enregistré dans sa catégorie,
    // sans réécrire les scores d'une autre catégorie ou les terrains communs.
    const saveDayEntryMatch = async (eventId, edited, base) => {
        if (navigator.onLine === false)
            throw new Error('Hors connexion : attends la reconnexion avant d’enregistrer les scores.');
        if (!hubIsEditor)
            throw new Error('Accès organisateur requis.');
        if (hubStatus !== 'online' || !dbRef.current || cloudFromCache)
            throw new Error('Aucun résultat enregistré : Firebase n’est pas connecté au serveur. Reconnecte-toi et réessaie.');
        if (!loadedDocs[eventId])
            throw new Error('Le calendrier de cette catégorie est encore en chargement.');
        const scoreFields = ['score1', 'score2', 'pens1', 'pens2'];
        for (const field of scoreFields) {
            const v = edited[field];
            if (v !== null && v !== undefined && v !== '' && (!Number.isInteger(Number(v)) || Number(v) < 0))
                throw new Error('Scores et tirs au but : entiers positifs uniquement.');
        }
        if (edited.status === 'finished' && (edited.score1 == null || edited.score2 == null))
            throw new Error('Renseigne les deux scores pour terminer le match.');
        if (dayEntryIsKnockout(edited) && edited.status === 'finished' && Number(edited.score1) === Number(edited.score2) &&
            (edited.pens1 == null || edited.pens2 == null || Number(edited.pens1) === Number(edited.pens2)))
            throw new Error('Match de phase finale à égalité : indique un vainqueur aux tirs au but.');
        const normalized = { ...edited,
            score1: dayEntryCleanScore(edited.score1), score2: dayEntryCleanScore(edited.score2),
            pens1: dayEntryCleanScore(edited.pens1), pens2: dayEntryCleanScore(edited.pens2) };
        const apply = (stored, teamList, rules) => {
            const latest = stored.find(m => m.id === normalized.id);
            if (!latest)
                throw new Error('Match introuvable : rafraîchis le calendrier.');
            if (dayEntryMatchSignature(latest) !== dayEntryMatchSignature(base))
                throw new Error('Ce résultat a changé sur un autre appareil. Recharge la page avant de réenregistrer.');
            const props = { score1: normalized.score1, score2: normalized.score2, pens1: normalized.pens1, pens2: normalized.pens2,
                status: normalized.status, mvp: normalized.mvp || '', mvpTeamId: normalized.mvpTeamId || null,
                // Un arbitre peut ajouter un carton en parallèle : ne jamais l'écraser
                // depuis cette feuille réservée aux buts et aux scores.
                events: [...(latest.events || []).filter(e => e.type !== 'goal'), ...(normalized.events || []).filter(e => e.type === 'goal')] };
            const merged = { ...latest, ...props };
            const updated = refreshDayEntryKnockouts(stored.map(m => m.id === latest.id ? merged : m), teamList, rules);
            return { saved: updated.find(m => m.id === latest.id), matches: updated };
        };
        let result = null, finalData = null, auditEvent = null;
        {
            const docRef = dbRef.current.collection('tournaments').doc(tournamentDocId(eventId));
            await dbRef.current.runTransaction(async (tx) => {
                const snap = await tx.get(docRef);
                if (!snap.exists)
                    throw new Error('Tournoi indisponible dans Firebase.');
                const data = snap.data() || {};
                result = apply(data.matches || [], data.teams || [], data.config || {});
                const before = (data.matches || []).find(m => m.id === edited.id);
                auditEvent = csvMatchAudit(eventId, before, result.saved, 'Saisie de la journée');
                finalData = { config: data.config || {}, teams: data.teams || [], matches: result.matches,
                    auditLog: data.auditLog || [] };
                const patch = { matches: result.matches, updatedAt: new Date().toISOString() };
                if (auditEvent)
                    patch.auditLog = firebase.firestore.FieldValue.arrayUnion(auditEvent);
                tx.set(docRef, patch, { merge: true });
            });
        }
        if (!(result === null || result === void 0 ? void 0 : result.saved) || !(finalData === null || finalData === void 0 ? void 0 : finalData.matches))
            throw new Error('Firebase n’a pas confirmé ce résultat.');
        // La transaction a été confirmée : mettre immédiatement la même version
        // à disposition de la saisie, du tableau de bord et des vues par équipe.
        try {
            localStorage.setItem(tournamentStorageKey(eventId, 'matches'), JSON.stringify(finalData.matches));
        }
        catch (e) { }
        if (auditEvent)
            csvRecordLocalAudit(eventId, auditEvent);
        setRecords(old => ({ ...old, [eventId]: {
                ...finalData, auditLog: auditEvent ? [...(finalData.auditLog || []), auditEvent] :
                    (finalData.auditLog || readLocalJson(csvHistoryKey(eventId), []))
            } }));
        return result.saved;
    };
    const eventData = event => records[event.id] || localRecord(event.id);
    const selectedDate = (current === null || current === void 0 ? void 0 : current.date) || TODAY_LOCAL();
    const otherEvents = catalog.filter(e => e.id !== (current === null || current === void 0 ? void 0 : current.id) && e.date === selectedDate).map(e => ({
        ...e, ...eventData(e)
    }));
    const busyEvents = catalog.filter(e => e.date === dateFilter).flatMap(e => {
        const data = eventData(e);
        const matches = (data.matches || []).filter(m => m.startTime && m.endTime).map(m => ({
            ...m, eventId: e.id, category: e.category, eventName: e.title, kind: 'match'
        }));
        const reservations = ((data.config && data.config.reservedSlots) || []).map(slot => ({
            ...slot, eventId: e.id, category: e.category, eventName: e.title, kind: 'réservation'
        }));
        return [...matches, ...reservations];
    }).sort((a, b) => String(a.startTime).localeCompare(String(b.startTime)) || String(a.fieldName || '').localeCompare(String(b.fieldName || '')));
    const fieldConflicts = busyEvents.filter((m, i) => busyEvents.some((other, j) => j !== i && planningConflict(m, other)));
    const livePlanningHealth = csvPlanningHealth(busyEvents, catalog, id => eventData(catalog.find(e => e.id === id) || {}), shortLimit, longLimit);
    const selectedHealthEntries = catalog.filter(e => e.date === selectedDate).flatMap(e => {
        var _a;
        const data = eventData(e);
        return [
            ...(data.matches || []).filter(m => m.startTime && m.endTime).map(m => ({ ...m, eventId: e.id, kind: 'match' })),
            ...(((_a = data.config) === null || _a === void 0 ? void 0 : _a.reservedSlots) || []).map(m => ({ ...m, eventId: e.id, kind: 'réservation' }))
        ];
    });
    const selectedHealth = csvPlanningHealth(selectedHealthEntries, catalog, id => eventData(catalog.find(e => e.id === id) || {}), shortLimit, longLimit);
    const selectedHealthCount = selectedHealth.conflicts.length + selectedHealth.rotation.length + selectedHealth.short.length + selectedHealth.long.length;
    const conflictPairs = planningConflictPairs(busyEvents);
    const cloudReady = hubStatus !== 'loading' && hubStatus !== 'error' &&
        (hubStatus !== 'online' || catalog.filter(e => e.date === selectedDate).every(e => !!loadedDocs[e.id]));
    const historyOfDay = catalog.filter(e => e.date === dateFilter).flatMap(e => {
        const stored = eventData(e);
        const historyEntries = [...(Array.isArray(stored.auditLog) ? stored.auditLog : []),
            ...readLocalJson(csvHistoryKey(e.id), [])];
        const timeline = [...new Map(historyEntries.map(entry => [entry.auditId, entry])).values()];
        return timeline.map(entry => ({ ...entry, eventId: e.id, category: e.category }));
    }).sort((a, b) => String(b.at || '').localeCompare(String(a.at || ''))).slice(0, 100);
    const historyUndone = new Set(historyOfDay.filter(e => e.kind === 'undo_score').map(e => e.undoOf));
    const pauseForEvent = id => rotationMinutes((eventData(catalog.find(e => e.id === id) || {}).config || {}).breakDuration);
    const sameDayCategories = catalog.filter(e => e.date === dateFilter);
    const previewDelay = () => {
        setDelayNotice('');
        setDelayPreview(null);
        if (!hubIsEditor || hubStatus !== 'online' || !dbRef.current || sameDayCategories.some(e => !loadedDocs[e.id])) {
            setDelayNotice('Connecte Firebase et attends le chargement de toutes les catégories pour éviter les conflits.');
            return;
        }
        const plan = csvBuildDelayPlan(busyEvents, { from: delayFrom, minutes: delayMinutes, field: delayField }, pauseForEvent);
        if (plan.error)
            setDelayNotice('Aucun changement : ' + plan.error);
        else
            setDelayPreview(plan);
    };
    const previewRest = () => {
        setRestNotice('');
        setRestPreview(null);
        if (!hubIsEditor || hubStatus !== 'online' || !dbRef.current || sameDayCategories.some(e => !loadedDocs[e.id])) {
            setRestNotice('Attends la synchronisation des catégories pour calculer les échanges.');
            return;
        }
        const plan = csvBuildRestPlan(busyEvents, sameDayCategories, id => eventData(sameDayCategories.find(e => e.id === id)), shortLimit, longLimit);
        if (plan.moves.length)
            setRestPreview({ ...plan, date: dateFilter });
        else
            setRestNotice('Aucun échange de matchs de poule ne permet d’améliorer le bilan avec ces seuils.');
    };
    const applyPlanningChange = async (plan, rest = false) => {
        const setNotice = rest ? setRestNotice : setDelayNotice;
        const setPreview = rest ? setRestPreview : setDelayPreview;
        if (!hubIsEditor || !plan || delayWorking ||
            (rest && (plan.date !== dateFilter || plan.shortLimit !== shortLimit || plan.longLimit !== longLimit)))
            return;
        if (hubStatus !== 'online' || !dbRef.current) {
            setNotice('Connexion Firebase requise.');
            return;
        }
        setDelayWorking(true);
        setNotice('');
        let newMatchesById = {}, auditsById = {};
        try {
            const db = dbRef.current;
            await db.runTransaction(async (tx) => {
                // Toutes les catégories du jour sont lues avant toute écriture.
                const all = [];
                for (const event of sameDayCategories) {
                    const ref = db.collection('tournaments').doc(tournamentDocId(event.id));
                    all.push({ event, ref, snap: await tx.get(ref) });
                }
                const freshEntries = all.flatMap(x => {
                    var _a;
                    const data = x.snap.exists ? x.snap.data() : {};
                    return [
                        ...(data.matches || []).filter(m => m.startTime && m.endTime).map(m => ({ ...m, eventId: x.event.id, category: x.event.category, kind: 'match' })),
                        ...(((_a = data.config) === null || _a === void 0 ? void 0 : _a.reservedSlots) || []).filter(m => m.startTime && m.endTime).map(m => ({ ...m, eventId: x.event.id, category: x.event.category, kind: 'réservation' }))
                    ];
                }).sort((a, b) => String(a.startTime).localeCompare(String(b.startTime)) || String(a.fieldName || '').localeCompare(String(b.fieldName || '')));
                if (!rest && planningSignature(freshEntries) !== plan.signature)
                    throw new Error('Le calendrier a changé depuis la prévisualisation. Recalcule le retard.');
                const freshConfigById = Object.fromEntries(all.map(x => [x.event.id, x.snap.exists ? x.snap.data().config || {} : {}]));
                const freshPause = id => { var _a; return rotationMinutes((_a = freshConfigById[id]) === null || _a === void 0 ? void 0 : _a.breakDuration); };
                const freshRecords = new Map(all.map(x => [x.event.id, x.snap.exists ? x.snap.data() : {}]));
                const check = rest
                    ? csvBuildRestPlan(freshEntries, sameDayCategories, id => freshRecords.get(id), shortLimit, longLimit)
                    : csvBuildDelayPlan(freshEntries, { from: plan.from, minutes: plan.minutes, field: plan.field }, freshPause);
                if (check.error)
                    throw new Error(check.error);
                if (JSON.stringify(check.moves) !== JSON.stringify(plan.moves) ||
                    (rest && (JSON.stringify(check.before) !== JSON.stringify(plan.before) ||
                        JSON.stringify(check.after) !== JSON.stringify(plan.after))))
                    throw new Error('La proposition a changé, prévisualise à nouveau.');
                const moved = Object.fromEntries(check.moves.map(x => [x.eventId + '|' + x.id, x]));
                for (const x of all) {
                    if (!x.snap.exists)
                        throw new Error('Catégorie absente dans Firebase.');
                    const data = x.snap.data();
                    const mine = check.moves.filter(m => m.eventId === x.event.id);
                    if (!mine.length)
                        continue;
                    const updated = (data.matches || []).map(m => {
                        const next = moved[x.event.id + '|' + m.id];
                        return next ? { ...m, startTime: next.to, endTime: next.endTime,
                            ...(rest ? { fieldId: next.fieldId, fieldName: next.fieldName } : {}) } : m;
                    });
                    const audit = csvAuditEntry(rest ? 'rest_balance' : 'delay', x.event.id, {
                        detail: rest ? 'Rééquilibrage des repos' : `Retard de ${plan.minutes} min à partir de ${plan.from}`,
                        moves: mine.map(m => ({ id: m.id, from: m.from, to: m.to, fieldId: m.fieldId }))
                    });
                    tx.update(x.ref, { matches: updated, updatedAt: new Date().toISOString(),
                        auditLog: firebase.firestore.FieldValue.arrayUnion(audit) });
                    newMatchesById[x.event.id] = updated;
                    auditsById[x.event.id] = audit;
                }
            });
            for (const [id, updated] of Object.entries(newMatchesById)) {
                try {
                    localStorage.setItem(tournamentStorageKey(id, 'matches'), JSON.stringify(updated));
                }
                catch (e) { }
                csvRecordLocalAudit(id, auditsById[id]);
            }
            setRecords(old => {
                var _a;
                const next = { ...old };
                for (const [id, updated] of Object.entries(newMatchesById)) {
                    next[id] = { ...old[id], matches: updated,
                        auditLog: [...(((_a = old[id]) === null || _a === void 0 ? void 0 : _a.auditLog) || []), auditsById[id]] };
                }
                return next;
            });
            setResetEpoch(v => v + 1);
            setPreview(null);
            setNotice(rest ? `Rééquilibrage appliqué · ${plan.moves.length} matchs déplacés.` :
                `${plan.moves.length} match(s) décalé(s) de ${plan.minutes} minute(s), synchronisés dans Firebase.`);
        }
        catch (err) {
            setNotice('Aucun changement appliqué : ' + ((err === null || err === void 0 ? void 0 : err.message) || String(err)));
            setPreview(null);
        }
        finally {
            setDelayWorking(false);
        }
    };
    const undoScoreAudit = async (entry) => {
        if (!hubIsEditor || historyWorking || hubStatus !== 'online' || !dbRef.current || entry.kind !== 'score')
            return;
        if (!window.confirm('Rétablir le score, statut, buteurs et MVP précédents pour ce match ?'))
            return;
        setHistoryWorking(true);
        setHistoryNotice('');
        try {
            const db = dbRef.current;
            const doc = db.collection('tournaments').doc(tournamentDocId(entry.eventId));
            let finalMatches = null, audit = null;
            await db.runTransaction(async (tx) => {
                const snap = await tx.get(doc);
                if (!snap.exists)
                    throw new Error('Tournoi indisponible dans Firebase.');
                const data = snap.data() || {};
                const list = data.matches || [];
                const history = data.auditLog || [];
                if (history.some(x => x.kind === 'undo_score' && x.undoOf === entry.auditId))
                    throw new Error('Cette modification a déjà été annulée.');
                const previous = list.find(m => m.id === entry.matchId);
                if (!previous)
                    throw new Error('Match introuvable.');
                if (JSON.stringify(csvSnapshotScore(previous)) !== JSON.stringify(entry.after))
                    throw new Error('Le match a été modifié depuis. Annulation refusée pour éviter de perdre une nouvelle saisie.');
                const restored = { ...previous, ...entry.before };
                const candidate = refreshDayEntryKnockouts(list.map(m => m.id === previous.id ? restored : m), data.teams || [], data.config || {});
                // Ne jamais retirer un qualifié d'une finale déjà jouée.
                const affected = candidate.find((m, i) => {
                    var _a, _b;
                    return m.id !== 'dummy' &&
                        m.status === 'finished' && m.id !== entry.matchId &&
                        (m.team1Id !== ((_a = list[i]) === null || _a === void 0 ? void 0 : _a.team1Id) || m.team2Id !== ((_b = list[i]) === null || _b === void 0 ? void 0 : _b.team2Id));
                });
                if (affected)
                    throw new Error('Une rencontre suivante est déjà terminée : annulation automatique impossible.');
                audit = csvAuditEntry('undo_score', entry.eventId, {
                    undoOf: entry.auditId, matchId: entry.matchId, detail: 'Annulation : ' + (entry.detail || 'score'),
                    before: csvSnapshotScore(previous), after: csvSnapshotScore(restored)
                });
                finalMatches = candidate;
                tx.update(doc, { matches: finalMatches, updatedAt: new Date().toISOString(),
                    auditLog: firebase.firestore.FieldValue.arrayUnion(audit) });
            });
            csvRecordLocalAudit(entry.eventId, audit);
            try {
                localStorage.setItem(tournamentStorageKey(entry.eventId, 'matches'), JSON.stringify(finalMatches));
            }
            catch (e) { }
            setRecords(old => {
                var _a;
                return ({ ...old, [entry.eventId]: { ...old[entry.eventId], matches: finalMatches,
                        auditLog: [...(((_a = old[entry.eventId]) === null || _a === void 0 ? void 0 : _a.auditLog) || []), audit] } });
            });
            setResetEpoch(v => v + 1);
            setHistoryNotice('Ancien résultat rétabli et synchronisé dans Firebase.');
        }
        catch (err) {
            setHistoryNotice('Annulation refusée : ' + ((err === null || err === void 0 ? void 0 : err.message) || String(err)));
        }
        finally {
            setHistoryWorking(false);
        }
    };
    const [alternationBusy, setAlternationBusy] = useState(false);
    const previewAlternation = async () => {
        var _a, _b;
        if (alternationBusy)
            return;
        setAlternateNotice('');
        setAlternatePreview(null);
        if (isViewer)
            return;
        const firstId = alternateFirst || ((_a = sameDayCategories[0]) === null || _a === void 0 ? void 0 : _a.id);
        const secondId = alternateSecond || ((_b = sameDayCategories.find(e => e.id !== firstId)) === null || _b === void 0 ? void 0 : _b.id);
        if (!firstId || !secondId || firstId === secondId) {
            setAlternateNotice('Sélectionne deux catégories différentes du même jour.');
            return;
        }
        setAlternateFirst(firstId);
        setAlternateSecond(secondId);
        if (hubStatus === 'loading' || hubStatus === 'error' ||
            (hubStatus === 'online' && sameDayCategories.some(e => !loadedDocs[e.id]))) {
            setAlternateNotice('Attends la synchronisation du planning commun avant de calculer une alternance.');
            return;
        }
        const first = sameDayCategories.find(e => e.id === firstId);
        const second = sameDayCategories.find(e => e.id === secondId);
        if (!first || !second) {
            setAlternateNotice('Les deux tournois doivent être programmés à la même date.');
            return;
        }
        setAlternationBusy(true);
        try {
            // Toujours prévisualiser les données réellement enregistrées dans
            // Firebase pour éviter un état React/localStorage légèrement décalé.
            let allDay = sameDayCategories.map(event => ({ event, data: eventData(event) }));
            if (hubStatus === 'online') {
                if (!dbRef.current)
                    throw new Error('Connexion Firebase indisponible.');
                allDay = await Promise.all(sameDayCategories.map(async (event) => {
                    const snap = await dbRef.current.collection('tournaments')
                        .doc(tournamentDocId(event.id)).get({ source: 'server' });
                    if (!snap.exists)
                        throw new Error(`Le tournoi ${event.category} n'est pas encore synchronisé sur Firebase.`);
                    const doc = snap.data() || {};
                    return { event, data: { config: doc.config || {}, teams: doc.teams || [], matches: doc.matches || [] } };
                }));
            }
            const selectedPair = [first, second].map(event => allDay.find(p => p.event.id === event.id));
            const plan = (alternateMode === 'waves' ? buildAlternatingWaves : buildAlternatingSchedule)(selectedPair, allDay, sharedFields);
            if (plan.error) {
                setAlternateNotice(plan.error);
                return;
            }
            // Empreintes de la prévisualisation serveur : le contrôle ne dépend
            // plus de la représentation JSON exacte des objets Firebase.
            plan.baselines = Object.fromEntries(selectedPair.map(p => [
                p.event.id, tournamentPlanningSignature(p.data)
            ]));
            plan.eventIds = selectedPair.map(p => p.event.id);
            plan.date = first.date;
            plan.mode = alternateMode;
            plan.rotations = selectedPair.map(p => {
                var _a;
                return ({ category: p.event.category,
                    minutes: rotationMinutes((_a = p.data.config) === null || _a === void 0 ? void 0 : _a.breakDuration) });
            });
            plan.restAnalysis = selectedPair.map(p => {
                const rows = plan.updatedById[p.event.id] || [];
                const allTeams = p.data.teams || [];
                const summary = allTeams.map(t => teamScheduleDiagnostics(sortedMatchesForTeam(rows, t.id)));
                return { category: p.event.category, quick: summary.reduce((n, x) => n + x.quick, 0),
                    long: summary.reduce((n, x) => n + x.long, 0) };
            });
            setAlternatePreview(plan);
            if (!plan.moves.length)
                setAlternateNotice('Ces calendriers respectent déjà l’alternance demandée.');
        }
        catch (err) {
            setAlternateNotice('Prévisualisation impossible : ' + (err.message || String(err)));
        }
        finally {
            setAlternationBusy(false);
        }
    };
    const applyAlternation = async () => {
        if (isViewer || alternationBusy || !alternatePreview || !alternatePreview.moves.length)
            return;
        if (hubStatus === 'loading' || hubStatus === 'error' ||
            (hubStatus === 'online' && sameDayCategories.some(e => !loadedDocs[e.id]))) {
            setAlternateNotice('Synchronisation indisponible : aucun horaire modifié.');
            return;
        }
        const selected = (alternatePreview.eventIds || []).map(id => sameDayCategories.find(e => e.id === id));
        if (selected.length !== 2 || selected.some(x => !x) || selected[0].date !== alternatePreview.date ||
            alternateMode !== alternatePreview.mode) {
            setAlternatePreview(null);
            setAlternateNotice('La sélection, la date ou la formule a changé. Prévisualise à nouveau.');
            return;
        }
        if (hubStatus !== 'online' && selected.some(event => tournamentPlanningSignature(eventData(event)) !== alternatePreview.baselines[event.id])) {
            setAlternatePreview(null);
            setAlternateNotice('Le calendrier local a réellement changé : prévisualise à nouveau.');
            return;
        }
        if (!window.confirm(`Appliquer l'alternance des matchs ${selected[0].category} / ${selected[1].category} ?\n${alternatePreview.moves.length} rencontre(s) seront repositionnées. Aucun score ne sera effacé.`))
            return;
        setAlternationBusy(true);
        try {
            let updatedById = {};
            if (hubStatus === 'online') {
                const db = dbRef.current;
                if (!db)
                    throw new Error('Firebase indisponible.');
                await db.runTransaction(async (tx) => {
                    // Toutes les lectures sont faites avant les écritures Firestore.
                    const snapshots = [];
                    for (const event of sameDayCategories) {
                        const ref = db.collection('tournaments').doc(tournamentDocId(event.id));
                        snapshots.push({ event, ref, snap: await tx.get(ref) });
                    }
                    for (const event of selected) {
                        const found = snapshots.find(x => x.event.id === event.id);
                        if (!(found === null || found === void 0 ? void 0 : found.snap.exists))
                            throw new Error(`Le tournoi ${event.category} n'existe plus sur Firebase.`);
                        if (tournamentPlanningSignature(found.snap.data()) !== alternatePreview.baselines[event.id])
                            throw new Error(`Le planning de ${event.category} a réellement changé. Prévisualise à nouveau.`);
                    }
                    const proposals = {};
                    for (const event of selected) {
                        const fresh = snapshots.find(x => x.event.id === event.id).snap.data();
                        proposals[event.id] = applyAlternationToFreshMatches(fresh.matches || [], alternatePreview.updatedById[event.id]);
                    }
                    const freshEntries = snapshots.flatMap(item => {
                        var _a;
                        const data = item.snap.exists ? item.snap.data() : {};
                        const games = proposals[item.event.id] || data.matches || [];
                        return [
                            ...games.filter(m => m.startTime && m.endTime).map(m => ({ ...m, eventId: item.event.id, kind: 'match' })),
                            ...(((_a = data.config) === null || _a === void 0 ? void 0 : _a.reservedSlots) || []).filter(x => x.startTime && x.endTime)
                                .map(x => ({ ...x, eventId: item.event.id, kind: 'réservation' }))
                        ];
                    });
                    const movedKeys = new Set(alternatePreview.moves.map(m => `${m.eventId}::match::${m.id}`));
                    if (planningConflictPairs(freshEntries).some(([a, b]) => movedKeys.has(planningKey(a)) || movedKeys.has(planningKey(b))))
                        throw new Error('Un créneau déplacé est réellement occupé : prévisualise à nouveau.');
                    const now = new Date().toISOString();
                    for (const event of selected) {
                        const found = snapshots.find(x => x.event.id === event.id);
                        tx.update(found.ref, { matches: proposals[event.id], updatedAt: now });
                    }
                    updatedById = proposals;
                });
            }
            else {
                for (const event of selected) {
                    updatedById[event.id] = applyAlternationToFreshMatches(eventData(event).matches || [], alternatePreview.updatedById[event.id]);
                }
            }
            for (const event of selected)
                localStorage.setItem(tournamentStorageKey(event.id, 'matches'), JSON.stringify(updatedById[event.id]));
            setRecords(old => {
                const updated = { ...old };
                for (const event of selected)
                    updated[event.id] = { ...old[event.id], matches: updatedById[event.id] };
                return updated;
            });
            // Remonter la fiche active avec le nouveau planning même hors ligne.
            setResetEpoch(epoch => epoch + 1);
            setAlternateNotice(`Alternance appliquée : ${alternatePreview.moves.length} match(s) repositionné(s)` +
                (hubStatus === 'online' ? ' et synchronisés avec Firebase.' : ' localement uniquement.'));
            setAlternatePreview(null);
        }
        catch (err) {
            setAlternateNotice('Aucun changement appliqué : ' + (err.message || String(err)));
        }
        finally {
            setAlternationBusy(false);
        }
    };
    // Ajustement ciblé des rencontres et réservations en conflit.
    const canAdjustEntry = entry => entry.kind === 'réservation' ||
        !['finished', 'playing', 'live', 'started', 'in_progress'].includes(entry.status);
    const editPlanningEntry = entry => {
        var _a;
        if (isViewer || !canAdjustEntry(entry))
            return;
        const duration = planningMinutes(entry.endTime) - planningMinutes(entry.startTime);
        if (duration <= 0 || duration > 180) {
            setRepairNotice('Durée de ce créneau invalide.');
            return;
        }
        setRepairPreview(null);
        setRepairNotice('');
        setManualPlanningEdit({ key: planningKey(entry), eventId: entry.eventId, id: entry.id,
            kind: entry.kind, category: entry.category, startTime: entry.startTime,
            duration, fieldId: entry.fieldId || ((_a = sharedFields[0]) === null || _a === void 0 ? void 0 : _a.id) || '' });
    };
    const editingSource = manualPlanningEdit && busyEvents.find(e => planningKey(e) === manualPlanningEdit.key);
    const editingStart = manualPlanningEdit ? planningMinutes(manualPlanningEdit.startTime) : -1;
    const editingEnd = manualPlanningEdit ? editingStart + manualPlanningEdit.duration : -1;
    const editingTimeValid = !!(editingSource && editingStart >= 0 && editingEnd <= 24 * 60 &&
        editingEnd > editingStart && sharedFields.some(f => f.id === manualPlanningEdit.fieldId));
    const editingCandidate = editingTimeValid ? { ...editingSource,
        startTime: manualPlanningEdit.startTime, endTime: planningTime(editingEnd),
        fieldId: manualPlanningEdit.fieldId,
        fieldName: ((_b = sharedFields.find(f => f.id === manualPlanningEdit.fieldId)) === null || _b === void 0 ? void 0 : _b.name) || 'Terrain' } : null;
    const editingCollisions = editingCandidate ? busyEvents.filter(e => planningKey(e) !== manualPlanningEdit.key &&
        planningConflict(editingCandidate, e)) : [];
    const saveManualPlanningEdit = async () => {
        var _a;
        if (isViewer || !manualPlanningEdit || !editingCandidate || editingCollisions.length)
            return;
        if (hubStatus === 'loading' || hubStatus === 'error' ||
            (hubStatus === 'online' && catalog.filter(e => e.date === dateFilter).some(e => !loadedDocs[e.id]))) {
            setRepairNotice('Planning non synchronisé : impossible de valider ce déplacement en sécurité.');
            return;
        }
        const origin = catalog.find(e => e.id === manualPlanningEdit.eventId);
        if (!origin || origin.date !== dateFilter)
            return;
        const originalData = eventData(origin);
        if (!canAdjustEntry(editingSource)) {
            setRepairNotice('Un match commencé ou terminé ne peut pas être déplacé.');
            return;
        }
        const isReservation = manualPlanningEdit.kind === 'réservation';
        const list = isReservation ? (((_a = originalData.config) === null || _a === void 0 ? void 0 : _a.reservedSlots) || []) : (originalData.matches || []);
        if (!list.some(x => x.id === manualPlanningEdit.id)) {
            setRepairNotice('Ce créneau a changé. Actualise le planning.');
            return;
        }
        const nextList = list.map(x => x.id === manualPlanningEdit.id ? { ...x,
            startTime: editingCandidate.startTime, endTime: editingCandidate.endTime,
            fieldId: editingCandidate.fieldId, fieldName: editingCandidate.fieldName } : x);
        const nextData = isReservation ? { ...originalData, config: { ...originalData.config, reservedSlots: nextList } } :
            { ...originalData, matches: nextList };
        if (!window.confirm(`Déplacer ${editingSource.category} : ${editingSource.startTime} vers ${editingCandidate.startTime} sur ${editingCandidate.fieldName} ? Les scores seront conservés.`))
            return;
        const manualAudit = csvAuditEntry('manual_planning', origin.id, {
            detail: (isReservation ? 'Réservation' : 'Match') + ' · ' + editingSource.startTime + ' → ' + editingCandidate.startTime +
                ' · ' + editingCandidate.fieldName,
            moves: [{ id: manualPlanningEdit.id, from: editingSource.startTime, to: editingCandidate.startTime,
                    fieldId: editingCandidate.fieldId }]
        });
        try {
            if (hubStatus === 'online') {
                if (!dbRef.current)
                    throw new Error('Firebase non disponible.');
                const db = dbRef.current;
                const dayEvents = catalog.filter(e => e.date === dateFilter);
                await db.runTransaction(async (tx) => {
                    var _a;
                    // On lit TOUS les documents de la journée avant la moindre écriture :
                    // le conflit est recontrôlé même si un autre appareil vient de bouger un match.
                    const versions = [];
                    for (const event of dayEvents) {
                        const ref = db.collection('tournaments').doc(tournamentDocId(event.id));
                        versions.push({ event, ref, snap: await tx.get(ref) });
                    }
                    const target = versions.find(v => v.event.id === origin.id);
                    if (!(target === null || target === void 0 ? void 0 : target.snap.exists))
                        throw new Error('Catégorie absente du Cloud.');
                    const currentList = isReservation ? (((_a = target.snap.data().config) === null || _a === void 0 ? void 0 : _a.reservedSlots) || []) : (target.snap.data().matches || []);
                    if (JSON.stringify(currentList) !== JSON.stringify(list))
                        throw new Error('Ce calendrier a été modifié depuis un autre appareil. Réessaie.');
                    const freshEvents = versions.flatMap(v => {
                        var _a;
                        const source = v.snap.exists ? v.snap.data() : {};
                        const currentMatches = v.event.id === origin.id && !isReservation ? nextList : (source.matches || []);
                        const currentSlots = v.event.id === origin.id && isReservation ? nextList : (((_a = source.config) === null || _a === void 0 ? void 0 : _a.reservedSlots) || []);
                        return [
                            ...currentMatches.filter(m => m.startTime && m.endTime).map(m => ({ ...m, eventId: v.event.id, category: v.event.category, kind: 'match' })),
                            ...currentSlots.filter(r => r.startTime && r.endTime).map(r => ({ ...r, eventId: v.event.id, category: v.event.category, kind: 'réservation' }))
                        ];
                    });
                    const changed = freshEvents.find(x => planningKey(x) === manualPlanningEdit.key);
                    if (!changed || freshEvents.some(x => planningKey(x) !== manualPlanningEdit.key && planningConflict(changed, x)))
                        throw new Error('Ce créneau entre encore en conflit avec une autre rencontre ou réservation.');
                    if (isReservation) {
                        tx.update(target.ref, { 'config.reservedSlots': nextList, updatedAt: new Date().toISOString(),
                            auditLog: firebase.firestore.FieldValue.arrayUnion(manualAudit) });
                    }
                    else {
                        tx.update(target.ref, { matches: nextList, updatedAt: new Date().toISOString(),
                            auditLog: firebase.firestore.FieldValue.arrayUnion(manualAudit) });
                    }
                });
            }
            localStorage.setItem(tournamentStorageKey(origin.id, isReservation ? 'config' : 'matches'), JSON.stringify(isReservation ? nextData.config : nextList));
            csvRecordLocalAudit(origin.id, manualAudit);
            setRecords(old => {
                var _a;
                return ({ ...old, [origin.id]: { ...nextData,
                        auditLog: [...(((_a = old[origin.id]) === null || _a === void 0 ? void 0 : _a.auditLog) || []), manualAudit] } });
            });
            setResetEpoch(epoch => epoch + 1);
            setManualPlanningEdit(null);
            setRepairNotice('Créneau corrigé : ' + editingSource.category + ' · ' + editingCandidate.startTime + '–' + editingCandidate.endTime +
                ' sur ' + editingCandidate.fieldName + (hubStatus === 'online' ? ' (synchronisé).' : ' (local uniquement).'));
        }
        catch (err) {
            setRepairNotice('Correction non appliquée : ' + (err.message || String(err)));
        }
    };
    const previewPlanningRepair = () => {
        setRepairNotice('');
        if (hubStatus === 'loading' || (hubStatus === 'online' &&
            catalog.filter(e => e.date === dateFilter).some(e => !loadedDocs[e.id]))) {
            setRepairNotice('Le planning synchronisé est encore en cours de chargement.');
            return;
        }
        if (hubStatus === 'error') {
            setRepairNotice('Connexion Firebase en erreur : réparation suspendue pour éviter de désynchroniser les catégories.');
            return;
        }
        const plan = buildPlanningRepair(busyEvents, sharedFields);
        setRepairPreview(plan);
        if (!plan.moves.length)
            setRepairNotice('Aucun match non commencé ne peut être déplacé automatiquement : modifie manuellement les rencontres bloquées.');
    };
    const applyPlanningRepair = async () => {
        if (!repairPreview || !repairPreview.moves.length || isViewer)
            return;
        if (planningSignature(busyEvents) !== repairPreview.signature) {
            setRepairPreview(null);
            setRepairNotice('Le planning a changé. Recalcule la proposition avant de confirmer.');
            return;
        }
        if (hubStatus === 'loading' || hubStatus === 'error') {
            setRepairNotice('La synchronisation des catégories n’est pas prête. Aucun horaire n’a été changé.');
            return;
        }
        const ids = [...new Set(repairPreview.moves.map(m => m.eventId))];
        const modified = ids.map(id => {
            const event = catalog.find(e => e.id === id);
            const data = eventData(event);
            const changes = repairPreview.moves.filter(m => m.eventId === id);
            const byId = new Map(changes.map(m => [m.id, m]));
            return { id, original: data.matches || [], updated: (data.matches || []).map(m => {
                    const change = byId.get(m.id);
                    return change ? { ...m, startTime: change.startTime, endTime: change.endTime,
                        fieldId: change.fieldId, fieldName: change.fieldName } : m;
                }) };
        });
        try {
            if (hubStatus === 'online') {
                if (!dbRef.current || catalog.filter(e => e.date === dateFilter).some(e => !loadedDocs[e.id]))
                    throw new Error('La synchronisation du planning général n’est pas terminée.');
                const db = dbRef.current;
                await db.runTransaction(async (tx) => {
                    const docs = [];
                    // Toutes les lectures précèdent les écritures (exigence Firestore).
                    for (const change of modified) {
                        const ref = db.collection('tournaments').doc(tournamentDocId(change.id));
                        docs.push({ change, ref, snap: await tx.get(ref) });
                    }
                    for (const item of docs) {
                        if (!item.snap.exists || JSON.stringify(item.snap.data().matches || []) !== JSON.stringify(item.change.original))
                            throw new Error('Un autre appareil a modifié des matchs. Actualise le planning et refais une proposition.');
                    }
                    for (const item of docs)
                        tx.update(item.ref, { matches: item.change.updated, updatedAt: new Date().toISOString() });
                });
            }
            for (const change of modified)
                localStorage.setItem(tournamentStorageKey(change.id, 'matches'), JSON.stringify(change.updated));
            setRecords(old => {
                const next = { ...old };
                for (const change of modified) {
                    const event = catalog.find(e => e.id === change.id);
                    next[change.id] = { ...eventData(event), matches: change.updated };
                }
                return next;
            });
            setResetEpoch(epoch => epoch + 1);
            setRepairNotice(repairPreview.moves.length + ' match(s) repositionné(s). ' +
                (hubStatus === 'online' ? 'Modifications enregistrées dans Firebase.' : 'Modifications locales uniquement : vérifie la synchronisation avant utilisation sur plusieurs appareils.'));
            setRepairPreview(null);
        }
        catch (err) {
            setRepairNotice('Aucune modification appliquée : ' + (err.message || String(err)));
        }
    };
    useEffect(() => {
        setRepairPreview(null);
        setManualPlanningEdit(null);
        setRepairNotice('');
        setAlternatePreview(null);
        setAlternateNotice('');
        setAlternateFirst('');
        setAlternateSecond('');
    }, [dateFilter]);
    const openPlanningReport = () => {
        const selection = busyEvents.filter(e => (reportCategory === 'all' || e.eventId === reportCategory) &&
            (reportField === 'all' || e.fieldId === reportField || e.exclusive));
        const data = selection.map(m => {
            var _a, _b;
            const source = eventData(catalog.find(e => e.id === m.eventId) || {});
            const team = id => { var _a; return ((_a = (source.teams || []).find(t => t.id === id)) === null || _a === void 0 ? void 0 : _a.name) || 'À déterminer'; };
            return { startTime: m.startTime || '', endTime: m.endTime || '', field: m.exclusive ? 'Tous terrains' :
                    m.fieldName || ((_a = sharedFields.find(f => f.id === m.fieldId)) === null || _a === void 0 ? void 0 : _a.name) || 'Terrain à définir',
                category: ((_b = catalog.find(e => e.id === m.eventId)) === null || _b === void 0 ? void 0 : _b.category) || 'Catégorie',
                title: m.kind === 'réservation' ? (m.title || 'Réservé') : (team(m.team1Id) + ' — ' + team(m.team2Id)),
                score: m.kind === 'réservation' ? '' : ((m.score1 != null && m.score2 != null) ? (m.score1 + ' – ' + m.score2) : ''),
                status: m.kind === 'réservation' ? 'Réservation' : m.status === 'finished' ? 'Terminé' : m.status === 'live' ? 'En direct' : 'À venir' };
        });
        try {
            localStorage.setItem('cslv_print_report_v60', JSON.stringify({ date: dateFilter, group: reportMode,
                created: new Date().toISOString(), matches: data }));
            const win = window.open('./imprimer.html', '_blank');
            if (!win)
                window.location.assign('./imprimer.html');
        }
        catch (e) {
            setHubMessage('Impression impossible : ' + e.message);
        }
    };
    const activateOffline = () => {
        if (!window.confirm('Activer la consultation hors connexion sur cet appareil ? Des données des tournois consultés seront conservées localement. À utiliser seulement sur un appareil personnel ou de confiance.'))
            return;
        try {
            localStorage.setItem('cslv_offline_trusted_v60', 'yes');
            setOfflineReady(true);
            window.location.reload();
        }
        catch (e) {
            setHubMessage('Stockage local indisponible sur cet appareil.');
        }
    };
    const tournamentView = current && (!isViewer || (hubStatus === 'online' && loadedDocs[current.id]) || ((!netOnline || hubStatus === 'error') && csvCachedTournament(current.id))) && React.createElement(TournamentApp, { key: current.id + '-' + resetEpoch, tournament: current, tournamentRecord: hubStatus === 'online' && loadedDocs[current.id] ? records[current.id] : null, sharedFields: sharedFields, onFieldsChange: updateSharedFields, otherEvents: otherEvents, onTournamentUpdate: updateRecord, hubReady: cloudReady, hubIsEditor: hubIsEditor, onRoleChange: onRoleChange, spectatorSection: embeddedSpectator ? spectatorSection : null, organizerLinkPending: organizerLinkPending && !hubIsEditor, onOrganizerLinkHandled: acknowledgeOrganizerLink, onOpenDayEntry: () => { setDateFilter(selectedDate); setPage('dayEntry'); }, onOpenPlanning: () => { setDateFilter(selectedDate); setPage('planning'); }, onOpenBackup: () => { setShowBackupPanel(true); setBackupCandidate(null); setBackupNotice(''); window.scrollTo({ top: 0, behavior: 'smooth' }); }, hubStatus: hubStatus, requestedOrganizerTab: workspaceTab, onOrganizerTabChange: setWorkspaceTab, hubConflictsCount: catalog.filter(e => e.date === selectedDate).flatMap(e => {
                    var _a;
                    const data = eventData(e);
                    return [...(data.matches || []).filter(m => m.startTime && m.endTime).map(m => ({ ...m, eventId: e.id, kind: 'match' })),
                        ...(((_a = data.config) === null || _a === void 0 ? void 0 : _a.reservedSlots) || []).map(m => ({ ...m, eventId: e.id, kind: 'réservation' }))];
                }).reduce((sum, m, i, arr) => sum + (arr.slice(i + 1).some(o => planningConflict(m, o)) ? 1 : 0), 0) });
    if (embeddedSpectator) {
        const welcomeLoading = netOnline && !catalogSynced && hubStatus !== 'error';
        return React.createElement(CsvSpectatorWelcome, {
            day: viewerDay, dates: lockedViewerDay ? [lockedViewerDay] : publishedDays, events: publicEvents,
            records, fields: sharedFields, readyRecords: loadedDocs,
            activeId: current ? current.id : '',
            isLoading: welcomeLoading, offline: !netOnline || hubStatus === 'error',
            onChooseDay: selectPublicDay,
            onChooseCategory: selectTournament,
            section: spectatorSection,
            demoFinals,
            onOpen: setSpectatorSection,
            children: tournamentView,
            refreshing: catalogRefreshing,
            onRefresh: () => void refreshServerCatalog({ manual: true })
        });
    }
    // V6.7 : entrée Organisateur indépendante. Ne monte JAMAIS le tableau spectateur
    // avant la vérification, même lorsque les données Firebase sont encore en chargement.
    // Le PIN historique ne constitue pas une authentification Firebase : les droits
    // d'écriture réels doivent impérativement être limités par les règles Firestore.
    if (CSV_HOME_MODE === 'organizer' && !hubIsEditor) {
        return React.createElement("main", {
            className: "min-h-screen flex items-center justify-center csv-club-backdrop csv-v74-organizer text-slate-100 p-4 sm:p-8",
            style: { minHeight: '100dvh' }
        }, React.createElement("section", {
            role: "region", "aria-label": "Connexion CSV Organisateur",
            className: "w-full max-w-sm rounded-2xl border border-amber-600/60 bg-[#210a11] p-5 sm:p-7 shadow-2xl space-y-4"
        },
            React.createElement("div", { className: "flex items-center gap-3 border-b border-amber-900/50 pb-4" },
                React.createElement(ClubLogo, { className: "w-14 h-14 shrink-0" }),
                React.createElement("div", null,
                    React.createElement("div", { className: "text-[11px] uppercase tracking-widest text-amber-400 font-bold" }, "Tournoi CSV"),
                    React.createElement("h1", { className: "text-xl font-black text-amber-200" }, "Espace organisateur"),
                    React.createElement("p", { className: "text-xs text-slate-300" }, "Identifie-toi pour accéder à la gestion des tournois."))),
            React.createElement("form", { className: "space-y-3", onSubmit: e => { e.preventDefault(); verifyShellOrganizer('firebase'); } },
                React.createElement("p", { className: "text-xs font-bold text-emerald-200" }, "Connexion Firebase organisateur obligatoire"),
                React.createElement("label", { className: "block text-xs text-slate-200" }, "Adresse e-mail",
                    React.createElement("input", { type: "email", required: true, autoComplete: "username", inputMode: "email", value: shellEmail,
                        onChange: e => setShellEmail(e.target.value), placeholder: "compte organisateur",
                        className: "mt-1 block w-full min-h-[48px] rounded-lg bg-[#0e0708] border border-amber-900/70 px-3 text-white" })),
                React.createElement("label", { className: "block text-xs text-slate-200" }, "Mot de passe",
                    React.createElement("input", { type: "password", required: true, autoComplete: "current-password", value: shellPassword,
                        onChange: e => setShellPassword(e.target.value),
                        className: "mt-1 block w-full min-h-[48px] rounded-lg bg-[#0e0708] border border-amber-900/70 px-3 text-white" })),
                React.createElement("button", { type: "submit", disabled: shellLoginBusy, className: "w-full min-h-[48px] rounded-xl bg-emerald-700 text-white font-black disabled:opacity-50" },
                    shellLoginBusy ? "Vérification…" : "Se connecter")),
            false && React.createElement("details", { className: "rounded-xl border border-amber-900/60 bg-black/20 p-3 text-xs" },
                React.createElement("summary", { className: "text-amber-300 font-semibold cursor-pointer py-1" }, "Ancien accès par code PIN (transition)"),
                React.createElement("form", { className: "mt-3 space-y-2", onSubmit: e => { e.preventDefault(); verifyShellOrganizer('pin'); } },
                    React.createElement("label", { className: "block text-slate-200" }, "Code PIN",
                        React.createElement("input", { type: "password", required: true, autoComplete: "off", maxLength: 8, value: shellPin,
                            onChange: e => setShellPin(e.target.value),
                            className: "mt-1 block w-full min-h-[46px] rounded-lg bg-[#0e0708] border border-amber-900/70 px-3 text-white" })),
                    React.createElement("button", { type: "submit", disabled: shellLoginBusy, className: "w-full min-h-[44px] rounded-lg bg-amber-500 text-black font-bold disabled:opacity-50" }, "Valider le PIN"),
                    React.createElement("p", { className: "text-[11px] text-slate-400" }, "Le PIN ne donne pas de droits d'écriture sur une base Firebase protégée. Utilise un compte organisateur autorisé."))),
            shellLoginError && React.createElement("p", { role: "alert", className: "rounded-lg border border-rose-700/60 bg-rose-950/40 p-3 text-xs text-rose-200" }, shellLoginError),
            React.createElement("a", { href: "./rejoindre-organisateurs.html", className: "block text-center text-xs text-amber-300 underline py-2" }, "Créer mon compte / demander un accès organisateur"),
            React.createElement("a", { href: "./spectateur.html", className: "block text-center text-xs text-slate-300 underline py-2" }, "Ouvrir plutôt CSV Spectateur")
        ));
    }
    return React.createElement("div", { className: 'min-h-screen csv-club-backdrop text-slate-100 ' + (hubIsEditor ? 'csv-v74-organizer pb-24 xl:pb-0' : '') },
        hubIsEditor && React.createElement(React.Fragment, null,
            shellMoreOpen && React.createElement("div", { className: "xl:hidden fixed inset-0 z-[70] bg-black/65", role: "presentation", onClick: () => setShellMoreOpen(false) },
                React.createElement("section", { role: "dialog", "aria-modal": "true", "aria-label": "Menu organisateur", onClick: e => e.stopPropagation(), style: { bottom: 'calc(80px + env(safe-area-inset-bottom, 0px))' }, className: "csv-organizer-mobile-menu fixed inset-x-3 max-h-[72dvh] overflow-y-auto rounded-2xl border border-amber-600/50 bg-[#1b0a10] p-4 shadow-2xl space-y-3" },
                    React.createElement("div", { className: "flex items-center justify-between" },
                        React.createElement("h2", { className: "font-black text-amber-300" }, "\u2630 Menu organisateur"),
                        React.createElement("button", { type: "button", onClick: () => setShellMoreOpen(false), className: "min-h-[44px] px-3 text-sm text-slate-200", "aria-label": "Fermer le menu" }, "\u2715")),
                    React.createElement("div", { className: "text-[11px] font-black uppercase tracking-wide text-amber-400" }, "Pr\u00E9parer le tournoi"),
                    React.createElement("div", { className: "grid grid-cols-2 gap-2" }, [{ id: 'config', label: '⚙ Réglages & terrains' }, { id: 'teams', label: '👥 Équipes' }, { id: 'standings', label: '📊 Poules' }].map(item => React.createElement("button", { type: "button", key: item.id, onClick: () => openWorkspaceTab(item.id), className: "min-h-[48px] rounded-xl border border-red-900/60 bg-[#2b1118] px-3 text-left text-xs font-bold" }, item.label))),
                    React.createElement("div", { className: "text-[11px] font-black uppercase tracking-wide text-amber-400" }, "R\u00E9sultats et suivi"),
                    React.createElement("div", { className: "grid grid-cols-2 gap-2" }, [...(current && ((_d = (_c = eventData(current)) === null || _c === void 0 ? void 0 : _c.config) === null || _d === void 0 ? void 0 : _d.format) !== 'round_robin' ? [{ id: 'bracket', label: '🏆 Phases finales' }] : []),
                        { id: 'finalStandings', label: '🥇 Classement final' }, { id: 'stats', label: '📈 Statistiques' }].map(item => React.createElement("button", { type: "button", key: item.id, onClick: () => openWorkspaceTab(item.id), className: "min-h-[48px] rounded-xl border border-red-900/60 bg-[#2b1118] px-3 text-left text-xs font-bold" }, item.label))),
                    React.createElement("div", { className: "text-[11px] font-black uppercase tracking-wide text-amber-400" }, "Administration"),
                    React.createElement("div", { className: "grid grid-cols-2 gap-2" },
                        React.createElement("button", { type: "button", onClick: () => { setAdminToolsOpen(true); setShellMoreOpen(false); setPage('tournoi'); window.scrollTo({ top: 0, behavior: 'smooth' }); }, className: "min-h-[48px] rounded-xl border border-amber-700/60 bg-[#32131b] px-3 text-left text-xs font-bold" }, "\uD83D\uDDC2 G\u00E9rer les tournois"),
                        React.createElement("button", { type: "button", onClick: () => { setAdminToolsOpen(true); setShowBackupPanel(true); setShellMoreOpen(false); setPage('tournoi'); window.scrollTo({ top: 0, behavior: 'smooth' }); }, className: "min-h-[48px] rounded-xl border border-emerald-800/60 bg-[#12302b] px-3 text-left text-xs font-bold" }, "\uD83D\uDCBE Sauvegardes"),
                        firebase.apps.length && firebase.auth().currentUser &&
                          firebase.auth().currentUser.uid === CSV_APPROVED_ORGANIZER_UID &&
                          React.createElement("a", { href: "./gestion-organisateurs.html", className: "col-span-2 min-h-[46px] inline-flex items-center justify-center rounded-xl border border-amber-500/70 bg-[#38210d] text-amber-100 text-xs font-bold" }, "👥 Gérer les organisateurs"),
                        React.createElement("button", { type: "button", onClick: () => { onRoleChange('viewer'); setPage('tournoi'); setShellMoreOpen(false); }, className: "col-span-2 min-h-[46px] rounded-xl border border-amber-900/50 text-amber-200 text-xs font-bold" }, "\uD83D\uDC41 Passer en spectateur")))),
            React.createElement("nav", { "aria-label": "Navigation principale organisateur", className: "csv-organizer-mobile-menu xl:hidden fixed inset-x-0 bottom-0 z-40 border-t border-amber-800/50 bg-[#21090e]/95 backdrop-blur-lg shadow-2xl", style: { paddingBottom: 'max(env(safe-area-inset-bottom), 6px)' } },
                React.createElement("div", { className: "grid grid-cols-5 gap-1 px-2 pt-2" }, [{ id: 'dashboard', icon: '🏠', label: 'Accueil', active: page === 'tournoi' && workspaceTab === 'dashboard', click: () => openWorkspaceTab('dashboard') },
                    { id: 'matches', icon: '📅', label: 'Matchs', active: page === 'tournoi' && workspaceTab === 'matches', click: () => openWorkspaceTab('matches') },
                    { id: 'dayEntry', icon: '📝', label: 'Saisie', active: page === 'dayEntry', click: () => openWorkspacePage('dayEntry') },
                    { id: 'planning', icon: '🗺', label: 'Planning', active: page === 'planning', click: () => openWorkspacePage('planning') },
                    { id: 'more', icon: '☰', label: 'Plus', active: shellMoreOpen || (page === 'tournoi' && !['dashboard', 'matches'].includes(workspaceTab)), click: () => setShellMoreOpen(v => !v) }].map(item => React.createElement("button", { type: "button", key: item.id, onClick: item.click, "aria-current": item.active ? 'page' : undefined, "aria-expanded": item.id === 'more' ? shellMoreOpen : undefined, className: 'min-h-[56px] min-w-0 rounded-xl px-1 py-1.5 flex flex-col items-center justify-center gap-1 text-[10px] font-bold touch-manipulation ' + (item.active ? 'bg-amber-500 text-black' : 'text-slate-200') },
                    React.createElement("span", { className: "text-xl leading-none" }, item.icon),
                    React.createElement("span", { className: "truncate w-full text-center" }, item.label)))))),
        React.createElement("section", { className: "csv-v74-workspace-banner bg-[#22070c] border-b border-amber-900/30 px-3 sm:px-6 py-3 space-y-3" },
            React.createElement("div", { className: "max-w-7xl mx-auto space-y-2" },
                React.createElement("div", { className: "flex flex-wrap items-center justify-between gap-2" },
                    React.createElement("div", { className: "flex flex-wrap items-center gap-2 min-w-0" },
                        React.createElement("h1", { className: "font-black text-sm sm:text-base text-amber-300" }, "\u26BD Tournoi CSV"),
                        React.createElement("span", { className: "rounded-full border border-amber-800/60 px-2 py-1 text-[10px] font-bold text-slate-200" }, isViewer ? '👁 Spectateur' : '🔒 Organisateur'),
                        !isViewer && React.createElement("span", { className: 'rounded-full px-2 py-1 text-[10px] font-bold ' + (hubStatus === 'online' && netOnline && !cloudFromCache ? 'text-emerald-200' : 'text-amber-200') }, hubStatus === 'online' && netOnline && !cloudFromCache ? '● En ligne' : '⚠ Synchronisation à vérifier'),
                        !isViewer && current && React.createElement("span", { className: "text-xs text-slate-300" },
                            "\uD83D\uDCC5 ",
                            csvReadableDay(current.date))),
                    !isViewer && React.createElement("button", { type: "button", onClick: () => { setAdminToolsOpen(v => !v); setShellMoreOpen(false); }, "aria-expanded": adminToolsOpen, "aria-controls": "csv-admin-tools", className: 'hidden xl:inline-flex min-h-[42px] items-center px-4 py-2 rounded-xl border text-xs font-black ' + (adminToolsOpen ? 'bg-amber-500 text-black border-amber-400' : 'bg-[#301018] text-amber-200 border-amber-700/50') },
                        "\u2699 G\u00E9rer les tournois ",
                        adminToolsOpen ? '▲' : '▼')),
                !isViewer && React.createElement("nav", { "aria-label": "Espaces organisateur", className: "hidden xl:grid grid-cols-3 gap-2 rounded-xl bg-[#16090e] border border-amber-900/40 p-1.5" }, [{ id: 'tournoi', icon: '🏠', label: 'Tournoi', detail: 'Préparation et résultats' },
                    { id: 'dayEntry', icon: '📝', label: 'Saisie journée', detail: 'Scores de toutes les catégories' },
                    { id: 'planning', icon: '🗺', label: 'Planning général', detail: 'Terrains et horaires' }].map(item => React.createElement("button", { key: item.id, type: "button", "aria-current": page === item.id ? 'page' : undefined, onClick: () => openWorkspacePage(item.id), className: 'min-h-[50px] px-3 py-2 rounded-lg text-left flex items-center gap-3 border ' + (page === item.id ? 'bg-amber-500 text-black border-amber-400' : 'border-transparent hover:bg-[#34131a] text-slate-200') },
                    React.createElement("span", { className: "text-xl" }, item.icon),
                    React.createElement("span", { className: "flex flex-col gap-0.5" },
                        React.createElement("strong", { className: "text-sm" }, item.label),
                        React.createElement("span", { className: "text-[10px] opacity-75" }, item.detail))))),
                !isViewer && React.createElement("div", { className: "flex flex-wrap items-center gap-2 border border-amber-900/40 bg-[#17090c] px-3 py-2 rounded-xl" },
                    React.createElement("label", { htmlFor: "csv-organizer-day", className: "font-bold text-xs text-amber-200" }, "\uD83D\uDCC5 Journ\u00E9e"),
                    React.createElement("select", { id: "csv-organizer-day", className: "min-h-[42px] min-w-[155px] max-w-full flex-1 sm:flex-none rounded-lg bg-[#260f15] border border-amber-800/60 px-3 text-xs text-white", value: (current === null || current === void 0 ? void 0 : current.date) || '', onChange: e => { const next = catalog.find(t => t.date === e.target.value); if (next)
                            selectTournament(next.id); } }, [...new Set(catalog.map(e => e.date))].sort().map(date => React.createElement("option", { value: date, key: date }, csvReadableDay(date)))),
                    current && React.createElement("span", { className: 'rounded-lg px-2 py-1 text-[10px] font-bold ' + (csvDayIsPublished(catalog, current.date) ? 'bg-emerald-900/50 text-emerald-200' : 'bg-[#3a1720] text-amber-200') }, csvDayIsFullyPublished(catalog, current.date) ? '● Publiée' : csvDayIsPublished(catalog, current.date) ? '◐ Partielle' : '○ Masquée'),
                    React.createElement("span", { className: "hidden sm:inline text-[11px] text-slate-400" }, "S\u00E9lectionne une cat\u00E9gorie ci-dessous")),
                hubIsEditor && adminToolsOpen && React.createElement("section", { id: "csv-admin-tools", className: "rounded-xl border border-amber-700/50 bg-[#1b0b10] p-3 sm:p-4 space-y-3", "aria-label": "Gestion des tournois et journ\u00E9es" },
                    React.createElement("div", { className: "flex items-center justify-between gap-2" },
                        React.createElement("h2", { className: "font-black text-amber-300 text-sm" }, "\u2699 Gestion des tournois"),
                        React.createElement("button", { type: "button", onClick: () => setAdminToolsOpen(false), className: "min-h-[38px] px-3 text-xs text-slate-300", "aria-label": "Fermer la gestion" }, "\u2715 Fermer")),
                    React.createElement("div", { className: "grid grid-cols-2 sm:grid-cols-4 gap-2" },
                        React.createElement("button", { type: "button", onClick: () => { setDateInput(selectedDate); setShowCreate(true); setEditingEvent(null); }, className: "min-h-[46px] rounded-xl border border-amber-700/60 bg-[#32131b] p-2 text-xs font-bold text-amber-200" }, "\uFF0B Nouvelle cat\u00E9gorie"),
                        React.createElement("button", { type: "button", disabled: !current, onClick: () => { if (current) {
                                setEditingEvent({ ...current });
                                setShowCreate(false);
                            } }, className: "min-h-[46px] rounded-xl border border-amber-700/60 bg-[#32131b] p-2 text-xs font-bold text-amber-200 disabled:opacity-40" }, "\u270E Modifier / Dupliquer"),
                        csvHasOwnerSession() && React.createElement("button", { type: "button", disabled: !current || hubStatus !== 'online', onClick: toggleDayPublication, className: "min-h-[46px] rounded-xl border border-amber-700/60 bg-[#32131b] p-2 text-xs font-bold text-amber-200 disabled:opacity-40" }, current && csvDayIsFullyPublished(catalog, current.date) ? '🙈 Masquer la journée' : '📣 Publier la journée'),
                        React.createElement("button", { type: "button", onClick: () => { setShowBackupPanel(v => !v); setBackupCandidate(null); setBackupNotice(''); }, className: "min-h-[46px] rounded-xl border border-emerald-800/60 bg-[#12302b] p-2 text-xs font-bold text-emerald-100" }, "\uD83D\uDCBE Sauvegarder / Restaurer")),
                    React.createElement("div", { className: "flex flex-wrap items-center justify-between gap-2 border-t border-amber-900/40 pt-2" },
                        React.createElement("p", { className: "text-[11px] text-slate-400" }, "Gestion des cat\u00E9gories, journ\u00E9es et sauvegardes."),
                        !offlineReady && React.createElement("button", { type: "button", onClick: activateOffline, className: "min-h-[38px] rounded-lg border border-amber-700/60 px-3 py-1.5 text-xs font-bold text-amber-200" }, "\uD83D\uDCE5 Cache hors ligne (appareil priv\u00E9)"),
                        offlineReady && React.createElement("span", { className: "text-[11px] text-emerald-200" }, "\u2713 Consultation hors connexion pr\u00E9par\u00E9e"))),
                publicationNotice && hubIsEditor && React.createElement("p", { role: "status", className: "text-xs text-amber-200" }, publicationNotice),
                isViewer && React.createElement("div", { className: "space-y-2" },
                    React.createElement("div", { className: "flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300" },
                        React.createElement("span", null, publicEvents.length > 0 ? `📅 Programme de cette journée · ${publicEvents.length} catégorie(s)` : '📅 Aucun programme publié pour cette date'),
                        React.createElement("button", { type: "button", onClick: () => void refreshServerCatalog({ manual: true }), disabled: catalogRefreshing, className: "min-h-[40px] rounded-lg border border-amber-800/50 px-3 py-1 text-amber-200 font-bold disabled:opacity-40" }, catalogRefreshing ? '⏳ Actualisation…' : '↻ Actualiser le programme')),
                    catalogRefreshMessage && React.createElement("p", { role: "status", className: "text-xs text-amber-200" }, catalogRefreshMessage),
                    lockedViewerDay && React.createElement("p", { className: "text-[11px] text-slate-400" },
                        "\uD83D\uDD12 Ce lien QR est limit\u00E9 au ",
                        csvReadableDay(lockedViewerDay),
                        ". Pour choisir parmi toutes les journ\u00E9es publi\u00E9es, ouvre l\u2019adresse principale du site sans le param\u00E8tre \u00AB day \u00BB.")),
                isViewer && !lockedViewerDay && publishedDays.length > 0 && React.createElement("div", { className: "flex flex-wrap items-center gap-2 rounded-xl border border-amber-900/40 bg-[#17090c] px-3 py-2" },
                    React.createElement("label", { htmlFor: "csv-public-day", className: "text-xs text-amber-200 font-bold" }, "\uD83D\uDCC5 Journ\u00E9e publi\u00E9e"),
                    React.createElement("select", { id: "csv-public-day", value: viewerDay || '', onChange: e => selectPublicDay(e.target.value), className: "min-h-[44px] flex-1 min-w-[170px] bg-[#210b12] text-white border border-amber-800/60 rounded-lg px-3 text-sm" }, publishedDays.map(date => React.createElement("option", { key: date, value: date }, csvReadableDay(date))))),
                React.createElement("div", { className: "flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar" }, accessibleEvents.filter(e => isViewer || e.date === ((current === null || current === void 0 ? void 0 : current.date) || '')).map(e => React.createElement("button", { type: "button", key: e.id, onClick: () => selectTournament(e.id), className: 'whitespace-nowrap rounded-xl px-3 py-2 text-xs font-bold border ' +
                        (e.id === (current === null || current === void 0 ? void 0 : current.id) && page === 'tournoi' ? 'bg-amber-500 text-black border-amber-500' : 'bg-[#17080b] text-slate-200 border-red-900/70') }, e.category))),
                hubIsEditor && hubMessage && React.createElement("div", { role: "alert", className: "text-xs text-amber-300" },
                    "\u26A0 ",
                    hubMessage),
                hubIsEditor && (!netOnline || hubStatus !== 'online' || cloudFromCache) && React.createElement("div", { className: "flex flex-wrap gap-2 items-center justify-between rounded-lg border border-amber-900/40 bg-[#170c0d] px-3 py-2 text-xs", role: "status" },
                    React.createElement("span", { className: netOnline && hubStatus === 'online' && !cloudFromCache ? 'text-emerald-200' : 'text-amber-200' }, netOnline && hubStatus === 'online' && !cloudFromCache ? '🟢 Connecté — données synchronisées' : !netOnline ? '📴 Hors ligne — consultation du dernier programme chargé' : hubStatus === 'online' && cloudFromCache ? '🟡 Dernières données en cache — connexion Firebase à confirmer' :
                        hubStatus === 'loading' ? '⏳ Connexion en cours' : '⚠ Données potentiellement anciennes — Firebase indisponible'),
                    netOnline && hubStatus === 'error' && React.createElement("button", { type: "button", onClick: () => window.location.reload(), className: "min-h-[36px] rounded-lg border border-amber-700/60 px-3 py-1.5 font-bold" }, "\u21BB Reconnecter")),
                !isViewer && selectedHealthCount > 0 && React.createElement("div", { role: "alert", className: "flex flex-wrap gap-2 justify-between items-center rounded-lg border border-amber-600/60 bg-[#3b180d] px-3 py-2 text-xs text-amber-100" },
                    React.createElement("span", null,
                        "\uD83D\uDEA8 Planning du ",
                        csvReadableDay(selectedDate),
                        " : ",
                        selectedHealth.conflicts.length,
                        " conflit(s), ",
                        selectedHealth.rotation.length,
                        " rotation(s) insuffisante(s), ",
                        selectedHealth.short.length,
                        " repos court(s), ",
                        selectedHealth.long.length,
                        " attente(s) longue(s)."),
                    React.createElement("button", { type: "button", onClick: () => { setDateFilter(selectedDate); setPage('planning'); }, className: "rounded-md bg-amber-500 text-black font-black px-3 py-1.5" }, "Voir les alertes")),
                !isViewer && !netOnline && React.createElement("div", { role: "alert", className: "rounded-lg border border-rose-700 bg-rose-950/40 px-3 py-2 text-xs text-rose-200" }, "\u00C9dition d\u00E9conseill\u00E9e hors connexion. Attends le retour de Firebase pour saisir ou d\u00E9placer des matchs."),
                hubIsEditor && showBackupPanel && React.createElement("section", { "aria-label": "Sauvegarder et restaurer tous les tournois", className: "bg-[#130b12] rounded-2xl p-3 sm:p-5 border border-emerald-800/50 space-y-3" },
                    React.createElement("div", { className: "flex flex-wrap gap-2 items-center justify-between" },
                        React.createElement("div", null,
                            React.createElement("h3", { className: "font-black text-emerald-200 text-sm" }, "\uD83D\uDCBE Sauvegarde et restauration"),
                            React.createElement("p", { className: "text-xs text-slate-300 mt-1" }, "Toutes les cat\u00E9gories, \u00E9quipes, joueurs, rencontres, scores, r\u00E9servations et terrains.")),
                        React.createElement("button", { type: "button", onClick: () => setShowBackupPanel(false), "aria-label": "Fermer la sauvegarde", className: "text-xs text-slate-300 border border-slate-700 rounded-lg p-2" }, "\u2715 Fermer")),
                    React.createElement("div", { className: "grid grid-cols-1 md:grid-cols-2 gap-3" },
                        React.createElement("div", { className: "bg-[#082019] border border-emerald-900 rounded-xl p-3 space-y-2" },
                            React.createElement("div", { className: "font-bold text-emerald-200 text-sm" }, "1. T\u00E9l\u00E9charger une sauvegarde"),
                            React.createElement("p", { className: "text-xs text-slate-300" }, "Copie JSON de tous tes tournois. Contient les codes PIN : ne partage pas ce fichier."),
                            React.createElement("button", { type: "button", onClick: exportFullBackup, disabled: hubStatus === 'loading' || hubStatus === 'error' || (hubStatus === 'online' && !cloudBackupReady), className: "min-h-[44px] rounded-xl bg-emerald-600 text-white text-xs font-black px-4 disabled:opacity-40" }, "\u2B07 T\u00E9l\u00E9charger le fichier JSON")),
                        React.createElement("div", { className: "bg-[#2c1115] border border-red-900 rounded-xl p-3 space-y-2" },
                            React.createElement("div", { className: "font-bold text-rose-200 text-sm" }, "2. Restaurer une ancienne sauvegarde"),
                            React.createElement("p", { className: "text-xs text-slate-300" }, "Remplace toutes les donn\u00E9es du site. Une connexion Firebase active est obligatoire."),
                            React.createElement("input", { type: "file", accept: ".json,application/json", "aria-label": "Choisir une sauvegarde Tournoi CSV", onChange: e => { var _a; return importBackupFile((_a = e.target.files) === null || _a === void 0 ? void 0 : _a[0]); }, className: "block max-w-full text-xs text-slate-200 file:mr-2 file:py-2 file:px-3 file:rounded-lg file:border-0 file:bg-rose-900 file:text-white" }),
                            backupCandidate && React.createElement("div", { className: "space-y-2" },
                                React.createElement("p", { className: "text-xs text-amber-200" },
                                    "Sauvegarde du ",
                                    backupCandidate.exportedAt ? new Date(backupCandidate.exportedAt).toLocaleString('fr-FR') : 'jour non précisé',
                                    " : ",
                                    backupCandidate.catalog.length,
                                    " cat\u00E9gories et ",
                                    backupCandidate.catalog.reduce((n, e) => n + backupCandidate.records[e.id].matches.length, 0),
                                    " matchs."),
                                backupCandidate.legacyPublication && React.createElement("p", { role: "alert", className: "text-xs text-rose-200" }, "\u26A0 Ancienne sauvegarde : apr\u00E8s restauration, les dates seront publi\u00E9es par d\u00E9faut. V\u00E9rifie chaque journ\u00E9e avant de partager les liens."),
                                React.createElement("button", { type: "button", onClick: restoreFullBackup, disabled: backupWorking || !cloudBackupReady, className: "min-h-[44px] rounded-xl bg-rose-800 px-4 text-xs font-black text-white disabled:opacity-40" }, backupWorking ? 'Restauration…' : '⚠ Remplacer toutes les données')))),
                    backupNotice && React.createElement("p", { className: "text-xs font-semibold text-amber-200", role: "status" }, backupNotice)),
                hubIsEditor && hubStatus !== 'online' && React.createElement("div", { className: "text-[11px] text-amber-200" }, hubStatus === 'loading' ? '⏳ Chargement du planning commun…' : '⚠ Mode local : les autres appareils ne verront pas les catégories sans synchronisation Firebase.'),
                hubIsEditor && editingEvent && React.createElement("div", { className: "bg-[#130508] p-3 sm:p-4 border border-amber-900/40 rounded-xl space-y-3", role: "form", "aria-label": "Modifier l'onglet du tournoi" },
                    React.createElement("h3", { className: "text-sm text-amber-300 font-bold" },
                        "\u270F\uFE0F Modifier l'onglet ",
                        editingEvent.category),
                    React.createElement("div", { className: "grid grid-cols-1 sm:grid-cols-3 gap-3" },
                        React.createElement("label", { className: "text-xs text-amber-300" },
                            "Cat\u00E9gorie / nom de l'onglet",
                            React.createElement("input", { type: "text", maxLength: "60", value: editingEvent.category, onChange: e => setEditingEvent(old => ({ ...old, category: e.target.value })), className: "mt-1 w-full rounded-lg bg-black border border-red-950 p-2 text-white", placeholder: "U11, U13, Principal" })),
                        React.createElement("label", { className: "text-xs text-amber-300" },
                            "Nom dans la liste des tournois",
                            React.createElement("input", { type: "text", maxLength: "120", value: editingEvent.title, onChange: e => setEditingEvent(old => ({ ...old, title: e.target.value })), className: "mt-1 w-full rounded-lg bg-black border border-red-950 p-2 text-white" })),
                        React.createElement("label", { className: "text-xs text-amber-300" },
                            "Date",
                            React.createElement("input", { type: "date", value: editingEvent.date, onChange: e => setEditingEvent(old => ({ ...old, date: e.target.value })), className: "mt-1 w-full rounded-lg bg-black border border-red-950 p-2 text-white" }))),
                    React.createElement("p", { className: "text-[11px] text-slate-400" }, "La cat\u00E9gorie et sa date changent, mais ses \u00E9quipes, ses scores et son identifiant Firebase restent inchang\u00E9s. Le titre dans l'en-t\u00EAte du match se r\u00E8gle dans Configuration."),
                    React.createElement("p", { className: "text-[11px] text-slate-400" }, "Dupliquer copie les param\u00E8tres, les poules et les \u00E9quipes (avec leurs joueurs), mais cr\u00E9e un calendrier vierge, sans r\u00E9sultats ni r\u00E9servations."),
                    React.createElement("p", { className: "text-[11px] text-rose-200/80" }, "Suppression possible \u00E0 tout moment, m\u00EAme avant la fin des matchs, apr\u00E8s double confirmation. Firebase doit \u00EAtre synchronis\u00E9 pour \u00E9viter que les donn\u00E9es r\u00E9apparaissent. Le tournoi \u00AB Principal \u00BB est vid\u00E9 et reste disponible."),
                    React.createElement("div", { className: "flex flex-wrap gap-2" },
                        React.createElement("button", { type: "button", onClick: saveEventMetadata, className: "bg-amber-500 text-black font-black rounded-lg px-4 py-2 text-xs" }, "Enregistrer"),
                        React.createElement("button", { type: "button", onClick: duplicateTournament, disabled: hubStatus !== 'online' || !loadedDocs[editingEvent.id], className: "border border-amber-600/50 text-amber-200 bg-[#25100e] rounded-lg px-4 py-2 text-xs font-bold disabled:opacity-40" }, "\uD83D\uDCCB Dupliquer"),
                        React.createElement("button", { type: "button", onClick: () => setEditingEvent(null), className: "bg-[#37151b] text-slate-200 rounded-lg px-4 py-2 text-xs" }, "Annuler"),
                        React.createElement("button", { type: "button", onClick: deleteFinishedTournament, disabled: hubStatus !== 'online' || !loadedDocs[editingEvent.id], className: "border border-rose-800/80 bg-rose-950/40 text-rose-200 rounded-lg px-4 py-2 text-xs font-bold disabled:opacity-40 disabled:cursor-not-allowed", title: "Supprime le tournoi \u00E0 tout moment apr\u00E8s double confirmation" },
                            "\uD83D\uDDD1 ",
                            editingEvent.id === 'principal' ? 'Vider le tournoi' : 'Supprimer le tournoi'))),
                hubIsEditor && showCreate && React.createElement("div", { className: "grid grid-cols-1 sm:grid-cols-4 gap-2 bg-[#130508] p-3 border border-amber-900/40 rounded-xl" },
                    React.createElement("label", { className: "text-xs text-amber-300" },
                        "Cat\u00E9gorie",
                        React.createElement("input", { value: categoryInput, onChange: e => { setCategoryInput(e.target.value); setTitleInput('Tournoi ' + e.target.value); }, placeholder: "U13", className: "mt-1 w-full rounded-lg bg-black border border-red-950 p-2 text-white" })),
                    React.createElement("label", { className: "text-xs text-amber-300" },
                        "Nom du tournoi",
                        React.createElement("input", { value: titleInput, onChange: e => setTitleInput(e.target.value), className: "mt-1 w-full rounded-lg bg-black border border-red-950 p-2 text-white" })),
                    React.createElement("label", { className: "text-xs text-amber-300" },
                        "Date",
                        React.createElement("input", { type: "date", value: dateInput, onChange: e => setDateInput(e.target.value), className: "mt-1 w-full rounded-lg bg-black border border-red-950 p-2 text-white" })),
                    React.createElement("button", { type: "button", onClick: addTournament, className: "self-end rounded-lg bg-amber-500 py-2.5 font-bold text-xs text-black" }, "Cr\u00E9er la cat\u00E9gorie")))),
        page === 'dayEntry' && !isViewer ? React.createElement(React.Fragment, null,
            React.createElement("div", { className: "max-w-7xl mx-auto px-3 sm:px-6 pt-4" },
                React.createElement("label", { className: "text-xs font-bold text-amber-300" },
                    "\uD83D\uDCC5 Jour \u00E0 saisir",
                    React.createElement("input", { type: "date", value: dateFilter, onChange: e => setDateFilter(e.target.value), className: "ml-2 min-h-[42px] rounded-lg bg-[#0b0304] border border-red-900 px-3 text-white" }))),
            React.createElement(DayEntryPanel, { date: dateFilter, events: catalog.filter(e => e.date === dateFilter), records: Object.fromEntries(catalog.filter(e => e.date === dateFilter).map(e => [e.id, eventData(e)])), fields: sharedFields, onSave: saveDayEntryMatch, hubStatus: hubStatus })) : page === 'planning' && !isViewer ? React.createElement("main", { className: "max-w-7xl mx-auto px-3 sm:px-6 py-6 space-y-4" },
            React.createElement("div", { className: "flex flex-wrap justify-between items-center gap-3" },
                React.createElement("h2", { className: "text-lg font-black text-amber-300" }, "\uD83D\uDCC5 Planning g\u00E9n\u00E9ral \u2014 tous les terrains"),
                React.createElement("label", { className: "text-xs text-slate-300" },
                    "Jour ",
                    React.createElement("input", { type: "date", value: dateFilter, onChange: e => { setDateFilter(e.target.value); setRestPreview(null); setRestNotice(''); }, className: "ml-2 bg-[#260d11] rounded-lg border border-red-900 p-2 text-white" }))),
            React.createElement("section", { "aria-label": "Contr\u00F4le intelligent du planning", className: "rounded-xl border border-amber-800/60 bg-[#1b090e] p-3 sm:p-4 space-y-3" },
                React.createElement("div", { className: "flex flex-wrap justify-between items-center gap-2" },
                    React.createElement("h3", { className: "text-sm font-black text-amber-300" }, "\uD83D\uDEA8 Contr\u00F4le du planning"),
                    React.createElement("div", { className: "flex flex-wrap gap-2" },
                        React.createElement("label", { className: "text-[11px] text-slate-300" },
                            "Repos court",
                            React.createElement("select", { value: shortLimit, onChange: e => { setShortLimit(Number(e.target.value)); setRestPreview(null); setRestNotice(''); }, className: "ml-1 rounded bg-black border border-red-900 p-1 text-white" }, [15, 20, 25, 30, 40].map(n => React.createElement("option", { value: n, key: n },
                                n,
                                " min")))),
                        React.createElement("label", { className: "text-[11px] text-slate-300" },
                            "Longue attente",
                            React.createElement("select", { value: longLimit, onChange: e => { setLongLimit(Number(e.target.value)); setRestPreview(null); setRestNotice(''); }, className: "ml-1 rounded bg-black border border-red-900 p-1 text-white" }, [60, 75, 85, 100, 120].map(n => React.createElement("option", { value: n, key: n },
                                n,
                                " min")))))),
                React.createElement("div", { className: "grid grid-cols-2 sm:grid-cols-4 gap-2" }, [['⛔ Conflits', livePlanningHealth.conflicts.length], ['🔄 Rotations', livePlanningHealth.rotation.length], ['🟠 Repos courts', livePlanningHealth.short.length], ['⌛ Longues attentes', livePlanningHealth.long.length]].map(([label, count]) => React.createElement("div", { key: label, className: 'rounded-lg border px-3 py-2 ' + (count ? 'border-amber-700 bg-amber-950/40' : 'border-emerald-900/50 bg-emerald-950/20') },
                    React.createElement("p", { className: "text-[11px] text-slate-300" }, label),
                    React.createElement("p", { className: "text-xl font-black text-white" }, count)))),
                livePlanningHealth.conflicts.length + livePlanningHealth.rotation.length + livePlanningHealth.short.length + livePlanningHealth.long.length === 0 && React.createElement("p", { className: "text-xs text-emerald-200" }, "\u2705 Aucune anomalie d\u00E9tect\u00E9e avec les seuils actuels."),
                [['⛔ Conflits d’occupation', livePlanningHealth.conflicts, 'conflict'], ['🔄 Pauses de rotation insuffisantes', livePlanningHealth.rotation, 'rotation'], ['🟠 Repos trop courts', livePlanningHealth.short, 'short'], ['⌛ Attentes trop longues', livePlanningHealth.long, 'long']].map(([title, issues, kind]) => issues.length > 0 && React.createElement("details", { key: kind, className: "rounded-lg border border-red-900/50 bg-[#10080c] px-3 py-2", open: kind === 'conflict' },
                    React.createElement("summary", { className: "cursor-pointer text-xs font-bold text-amber-200" },
                        title,
                        " (",
                        issues.length,
                        ")"),
                    React.createElement("div", { className: "space-y-1 mt-2 max-h-48 overflow-y-auto text-[11px] text-slate-200" },
                        issues.slice(0, 70).map((issue, i) => React.createElement("p", { key: i, className: "border-b border-red-950/70 py-1" }, kind === 'short' || kind === 'long' ? React.createElement(React.Fragment, null,
                            issue.category,
                            " \u00B7 ",
                            React.createElement("strong", null, issue.name),
                            " : ",
                            issue.minutes,
                            " min de repos, entre ",
                            issue.previous.endTime,
                            " et ",
                            issue.next.startTime) :
                            React.createElement(React.Fragment, null,
                                issue.description,
                                " \u00B7 ",
                                issue.a.startTime,
                                "\u2013",
                                issue.a.endTime,
                                " / ",
                                issue.b.startTime,
                                "\u2013",
                                issue.b.endTime))),
                        issues.length > 70 && React.createElement("p", null,
                            "\u2026et ",
                            issues.length - 70,
                            " autre(s) anomalie(s)")))),
                React.createElement("button", { type: "button", onClick: previewRest,
                    disabled: delayWorking || hubStatus !== 'online',
                    className: "min-h-[42px] rounded-lg bg-amber-500 px-3 py-2 text-xs font-black text-black disabled:opacity-50" },
                    "Proposer un rééquilibrage des repos"),
                restNotice && React.createElement("p", { role: "status", className: "text-xs text-amber-200" }, restNotice),
                restPreview?.date === dateFilter && React.createElement("div", {
                    className: "rounded-xl border border-emerald-800/70 bg-emerald-950/20 p-3 space-y-2",
                    "aria-label": "Aperçu du rééquilibrage des repos" },
                    React.createElement("h4", { className: "text-sm font-bold text-emerald-300" }, "Bilan avant → après"),
                    React.createElement("div", { className: "flex flex-wrap gap-x-5 gap-y-1 text-sm text-white" },
                        React.createElement("p", null, `Repos courts (< ${restPreview.shortLimit} min) · ${restPreview.before.short} → ${restPreview.after.short}`),
                        React.createElement("p", null, `Attentes longues (> ${restPreview.longLimit} min) · ${restPreview.before.long} → ${restPreview.after.long}`)),
                    React.createElement("details", { open: true, className: "text-xs text-slate-200" },
                        React.createElement("summary", { className: "cursor-pointer font-bold text-amber-200" },
                            `${restPreview.moves.length} matchs à déplacer`),
                        React.createElement("ul", { className: "mt-2 max-h-56 overflow-auto space-y-2" },
                            restPreview.moves.map(m => React.createElement("li", { key: m.eventId + '|' + m.id },
                                React.createElement("strong", null, m.category + ' · ' + m.label),
                                React.createElement("div", null, `${m.from} · ${m.fromField} → ${m.to} · ${m.fieldName}`))))),
                    React.createElement("div", { className: "flex flex-wrap gap-2" },
                        React.createElement("button", { type: "button", disabled: delayWorking,
                            onClick: () => applyPlanningChange(restPreview, true),
                            className: "min-h-[42px] rounded-lg bg-emerald-700 px-4 py-2 text-xs font-black text-white disabled:opacity-50" },
                            delayWorking ? 'Enregistrement…' : 'Appliquer les échanges'),
                        React.createElement("button", { type: "button", disabled: delayWorking, onClick: () => setRestPreview(null),
                            className: "min-h-[42px] rounded-lg border border-slate-600 px-4 py-2 text-xs text-white" }, "Annuler")))),
            React.createElement("section", { "aria-label": "Imprimer un planning", className: "rounded-xl border border-emerald-800/50 bg-[#0c1917] p-3 sm:p-4 space-y-3" },
                React.createElement("h3", { className: "text-sm font-black text-emerald-200" }, "\uD83D\uDDA8\uFE0F Export PDF / impression"),
                React.createElement("p", { className: "text-xs text-slate-300" }, "Pr\u00E9pare un programme lisible sur papier : le navigateur permet de l'imprimer ou de l'enregistrer en PDF."),
                React.createElement("div", { className: "grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 items-end" },
                    React.createElement("label", { className: "text-xs text-slate-200" },
                        "Pr\u00E9sentation",
                        React.createElement("select", { value: reportMode, onChange: e => setReportMode(e.target.value), className: "mt-1 w-full min-h-[42px] bg-[#06100e] border border-emerald-900 rounded-lg px-2 text-white" },
                            React.createElement("option", { value: "field" }, "Regrouper par terrain"),
                            React.createElement("option", { value: "category" }, "Regrouper par cat\u00E9gorie"))),
                    React.createElement("label", { className: "text-xs text-slate-200" },
                        "Cat\u00E9gorie",
                        React.createElement("select", { value: reportCategory, onChange: e => setReportCategory(e.target.value), className: "mt-1 w-full min-h-[42px] bg-[#06100e] border border-emerald-900 rounded-lg px-2 text-white" },
                            React.createElement("option", { value: "all" }, "Toutes"),
                            sameDayCategories.map(e => React.createElement("option", { value: e.id, key: e.id }, e.category)))),
                    React.createElement("label", { className: "text-xs text-slate-200" },
                        "Terrain",
                        React.createElement("select", { value: reportField, onChange: e => setReportField(e.target.value), className: "mt-1 w-full min-h-[42px] bg-[#06100e] border border-emerald-900 rounded-lg px-2 text-white" },
                            React.createElement("option", { value: "all" }, "Tous"),
                            sharedFields.map(f => React.createElement("option", { value: f.id, key: f.id }, f.name)))),
                    React.createElement("button", { type: "button", disabled: busyEvents.length === 0, onClick: openPlanningReport, className: "min-h-[42px] rounded-lg bg-emerald-600 text-white px-3 font-black text-xs disabled:opacity-40" }, "\uD83D\uDCE4 Pr\u00E9parer l'impression / PDF"))),
            React.createElement("section", { className: "rounded-xl border border-amber-800/50 bg-[#1b090e] p-3 sm:p-4 space-y-3", "aria-label": "G\u00E9rer un retard de planning" },
                React.createElement("div", { className: "flex flex-wrap justify-between items-center gap-2" },
                    React.createElement("div", null,
                        React.createElement("h3", { className: "font-bold text-amber-300 text-sm" }, "\u23F0 G\u00E9rer un retard \u2014 Jour J"),
                        React.createElement("p", { className: "text-xs text-slate-400" }, "D\u00E9cale les rencontres non commenc\u00E9es apr\u00E8s une heure choisie. Les scores, r\u00E9servations et finales isol\u00E9es restent inchang\u00E9s. Pr\u00E9visualisation obligatoire."))),
                React.createElement("div", { className: "grid grid-cols-2 lg:grid-cols-4 gap-2 items-end" },
                    React.createElement("label", { className: "text-xs text-slate-300" },
                        "\u00C0 partir de",
                        React.createElement("input", { type: "time", value: delayFrom, onChange: e => { setDelayFrom(e.target.value); setDelayPreview(null); }, className: "mt-1 block w-full min-h-[43px] rounded-lg border border-red-900 bg-black px-2 text-white" })),
                    React.createElement("label", { className: "text-xs text-slate-300" },
                        "Retard",
                        React.createElement("select", { value: delayMinutes, onChange: e => { setDelayMinutes(Number(e.target.value)); setDelayPreview(null); }, className: "mt-1 block w-full min-h-[43px] rounded-lg border border-red-900 bg-black px-2 text-white" }, [5, 10, 15, 20, 25, 30, 45, 60, 90].map(m => React.createElement("option", { key: m, value: m },
                            m,
                            " min")))),
                    React.createElement("label", { className: "text-xs text-slate-300" },
                        "Terrains",
                        React.createElement("select", { value: delayField, onChange: e => { setDelayField(e.target.value); setDelayPreview(null); }, className: "mt-1 block w-full min-h-[43px] rounded-lg border border-red-900 bg-black px-2 text-white" },
                            React.createElement("option", { value: "all" }, "Tous les terrains"),
                            sharedFields.map(f => React.createElement("option", { value: f.id, key: f.id }, f.name)))),
                    React.createElement("button", { type: "button", disabled: delayWorking || hubStatus !== 'online', onClick: previewDelay, className: "min-h-[43px] rounded-lg bg-amber-500 text-black font-black text-xs disabled:opacity-40" }, "Pr\u00E9visualiser le retard")),
                delayNotice && React.createElement("p", { className: "text-xs font-semibold text-amber-200", role: "status" }, delayNotice),
                delayPreview && React.createElement("div", { className: "rounded-xl border border-emerald-800/70 bg-emerald-950/20 p-3 space-y-2" },
                    React.createElement("p", { className: "text-sm text-emerald-300 font-bold" },
                        delayPreview.moves.length,
                        " rencontre(s) \u00E0 d\u00E9caler de ",
                        delayPreview.minutes,
                        " min"),
                    React.createElement("div", { className: "text-xs text-slate-200 max-h-44 overflow-y-auto space-y-1" },
                        delayPreview.moves.slice(0, 18).map(m => { var _a; return React.createElement("div", { key: m.eventId + '-' + m.id },
                            m.category,
                            " \u00B7 ",
                            m.from,
                            " \u2192 ",
                            React.createElement("strong", { className: "text-emerald-300" }, m.to),
                            " \u00B7 ",
                            ((_a = sharedFields.find(f => f.id === m.fieldId)) === null || _a === void 0 ? void 0 : _a.name) || 'Terrain'); }),
                        delayPreview.moves.length > 18 && React.createElement("p", null,
                            "\u2026 et ",
                            delayPreview.moves.length - 18,
                            " autres matchs")),
                    React.createElement("div", { className: "flex flex-wrap gap-2" },
                        React.createElement("button", { type: "button", disabled: delayWorking, onClick: () => applyPlanningChange(delayPreview), className: "rounded-lg bg-emerald-700 px-4 py-2 text-xs font-black text-white disabled:opacity-50" }, delayWorking ? 'Enregistrement…' : 'Confirmer le décalage'),
                        React.createElement("button", { type: "button", onClick: () => setDelayPreview(null), className: "rounded-lg border border-slate-600 px-4 py-2 text-xs text-white" }, "Annuler")))),
            React.createElement("section", { className: "rounded-xl border border-red-900/70 bg-[#190b10] p-3 sm:p-4 space-y-3", "aria-label": "Historique des modifications" },
                React.createElement("button", { type: "button", className: "w-full flex items-center justify-between text-left min-h-[43px]", onClick: () => setHistoryOpen(v => !v), "aria-expanded": historyOpen },
                    React.createElement("span", { className: "font-bold text-amber-300 text-sm" },
                        "\u21A9\uFE0F Historique des modifications \u00B7 ",
                        historyOfDay.length,
                        " \u00E9v\u00E9nement(s)"),
                    React.createElement("span", { className: "text-xs text-slate-300" }, historyOpen ? 'Réduire ▲' : 'Afficher ▼')),
                historyOpen && React.createElement("div", { className: "space-y-2" },
                    React.createElement("p", { className: "text-xs text-slate-400" }, "Journal des scores saisis, des retards et des ajustements manuels depuis la V5.8. Le poste est identifi\u00E9, mais le nom de la personne n'est pas v\u00E9rifi\u00E9. Annulation des scores possible si rien n'a chang\u00E9 depuis."),
                    historyNotice && React.createElement("p", { className: "text-xs text-amber-200", role: "status" }, historyNotice),
                    !historyOfDay.length ? React.createElement("p", { className: "text-xs text-slate-400" }, "Aucune modification enregistr\u00E9e pour cette date.") :
                        React.createElement("div", { className: "max-h-80 overflow-y-auto space-y-2" }, historyOfDay.map((a, i) => {
                            var _a, _b, _c, _d, _e, _f, _g, _h, _j;
                            return React.createElement("div", { key: a.auditId || i, className: "rounded-lg border border-red-900/50 bg-[#10080c] p-2 flex flex-wrap gap-2 items-center justify-between" },
                                React.createElement("div", { className: "flex-1 min-w-[200px]" },
                                    React.createElement("div", { className: "text-xs text-white font-semibold" },
                                        a.kind === 'score' ? '⚽ Résultat' : a.kind === 'undo_score' ? '↩️ Annulation de score' : a.kind === 'delay' ? '⏰ Décalage' : '✏️ Modification',
                                        " \u00B7 ",
                                        a.category),
                                    React.createElement("div", { className: "text-[11px] text-slate-300" },
                                        a.detail || a.matchLabel || 'Modification',
                                        " \u00B7 ",
                                        a.actor || 'Organisateur',
                                        " \u00B7 ",
                                        a.at ? new Date(a.at).toLocaleString('fr-FR') : ''),
                                    a.kind === 'score' && React.createElement("div", { className: "text-[11px] text-amber-200" }, (_b = (_a = a.before) === null || _a === void 0 ? void 0 : _a.score1) !== null && _b !== void 0 ? _b : '-',
                                        "\u2013", (_d = (_c = a.before) === null || _c === void 0 ? void 0 : _c.score2) !== null && _d !== void 0 ? _d : '-',
                                        " \u2192 ", (_f = (_e = a.after) === null || _e === void 0 ? void 0 : _e.score1) !== null && _f !== void 0 ? _f : '-',
                                        "\u2013", (_h = (_g = a.after) === null || _g === void 0 ? void 0 : _g.score2) !== null && _h !== void 0 ? _h : '-'),
                                    (a.kind === 'delay' || a.kind === 'rest_balance') && React.createElement("div", { className: "text-[11px] text-amber-200" },
                                        ((_j = a.moves) === null || _j === void 0 ? void 0 : _j.length) || 0,
                                        " matchs d\u00E9plac\u00E9s")),
                                a.kind === 'score' && !historyUndone.has(a.auditId) && React.createElement("button", { type: "button", disabled: historyWorking || hubStatus !== 'online', onClick: () => undoScoreAudit(a), className: "min-h-[39px] rounded-lg border border-amber-700 px-3 py-1 text-xs text-amber-200 disabled:opacity-40" }, "Annuler ce score"));
                        })))),
            sameDayCategories.length >= 2 && React.createElement("section", { className: "bg-[#1b090e] rounded-xl border border-amber-800/50 p-3 sm:p-4 space-y-3", "aria-label": "Alterner deux tournois" },
                React.createElement("h3", { className: "text-amber-300 font-bold text-sm" }, "\uD83D\uDD04 Alterner les matchs de deux cat\u00E9gories"),
                React.createElement("p", { className: "text-xs text-slate-400" }, "Par vagues : tous les terrains servent une cat\u00E9gorie, puis l'autre au cr\u00E9neau suivant. Tu peux inverser l'ordre, choisir l'ancienne alternance match par match ou d\u00E9placer manuellement certains matchs apr\u00E8s validation. Les matchs commenc\u00E9s ou termin\u00E9s restent inchang\u00E9s ; les r\u00E9servations et finales exclusives restent prot\u00E9g\u00E9es."),
                React.createElement("div", { className: "flex flex-wrap items-center gap-3 text-xs" },
                    React.createElement("label", { className: "text-slate-200" },
                        "Type d'alternance",
                        React.createElement("select", { value: alternateMode, onChange: e => { setAlternateMode(e.target.value); setAlternatePreview(null); }, className: "ml-2 rounded-lg bg-black border border-red-900 px-3 py-2 text-white" },
                            React.createElement("option", { value: "waves" }, "Par vagues \u2014 2 terrains U11, puis 2 terrains U13\u2026"),
                            React.createElement("option", { value: "single" }, "Match par match \u2014 alternance libre"))),
                    React.createElement("span", { className: "text-slate-400" }, "Le premier tournoi joue la premi\u00E8re vague. Inverse les deux s\u00E9lections pour changer l'ordre. Les matchs d\u00E9j\u00E0 jou\u00E9s restent \u00E0 leur place.")),
                React.createElement("div", { className: "grid grid-cols-1 sm:grid-cols-3 gap-2" },
                    React.createElement("label", { className: "text-xs text-slate-200" },
                        "Premier tournoi",
                        React.createElement("select", { value: alternateFirst, onChange: e => { setAlternateFirst(e.target.value); setAlternatePreview(null); }, className: "mt-1 w-full rounded-lg bg-black border border-red-900 p-2 text-white" },
                            React.createElement("option", { value: "" }, "Choisir\u2026"),
                            sameDayCategories.map(e => React.createElement("option", { key: e.id, value: e.id },
                                e.category,
                                " \u2014 ",
                                e.title)))),
                    React.createElement("label", { className: "text-xs text-slate-200" },
                        "Second tournoi",
                        React.createElement("select", { value: alternateSecond, onChange: e => { setAlternateSecond(e.target.value); setAlternatePreview(null); }, className: "mt-1 w-full rounded-lg bg-black border border-red-900 p-2 text-white" },
                            React.createElement("option", { value: "" }, "Choisir\u2026"),
                            sameDayCategories.filter(e => e.id !== alternateFirst).map(e => React.createElement("option", { key: e.id, value: e.id },
                                e.category,
                                " \u2014 ",
                                e.title)))),
                    React.createElement("div", { className: "flex gap-2 sm:self-end" },
                        React.createElement("button", { type: "button", onClick: () => {
                                var _a, _b;
                                const a = alternateFirst || ((_a = sameDayCategories[0]) === null || _a === void 0 ? void 0 : _a.id) || '';
                                const b = alternateSecond || ((_b = sameDayCategories.find(x => x.id !== a)) === null || _b === void 0 ? void 0 : _b.id) || '';
                                setAlternateFirst(b);
                                setAlternateSecond(a);
                                setAlternatePreview(null);
                                setAlternateNotice('');
                            }, className: "px-3 py-2 rounded-lg border border-amber-700/50 text-amber-200 text-xs" }, "\u21C4 Inverser"),
                        React.createElement("button", { type: "button", onClick: previewAlternation, disabled: alternationBusy, className: "flex-1 px-3 py-2 rounded-lg bg-amber-500 text-black text-xs font-black disabled:opacity-50" }, alternationBusy ? "Synchronisation…" : "Prévisualiser"))),
                alternateNotice && React.createElement("p", { role: "status", className: "text-xs text-amber-300" }, alternateNotice),
                alternatePreview && React.createElement("div", { className: "border-t border-amber-800/40 pt-3 space-y-2" },
                    React.createElement("p", { className: "text-xs text-slate-200" },
                        alternatePreview.moves.length,
                        " rencontre(s) \u00E0 repositionner. Aper\u00E7u :"),
                    React.createElement("p", { className: "text-xs text-amber-200" },
                        "\u23F1 Rotation incluse : ",
                        (alternatePreview.rotations || []).map(r => `${r.category} ${r.minutes} min`).join(' · '),
                        ". La pause de chaque cat\u00E9gorie s'applique apr\u00E8s ses matchs."),
                    alternatePreview.restAnalysis && React.createElement("div", { className: "grid grid-cols-1 sm:grid-cols-2 gap-2" },
                        alternatePreview.restAnalysis.map(a => React.createElement("div", { key: a.category, className: "rounded-lg border border-amber-900/40 bg-[#100508] p-2 text-xs text-slate-200" },
                            React.createElement("strong", { className: "text-amber-300" }, a.category),
                            " \u00B7 ",
                            a.quick,
                            " encha\u00EEnement(s) rapproch\u00E9(s) \u00B7 ",
                            a.long,
                            " attente(s) longues")),
                        React.createElement("p", { className: "sm:col-span-2 text-[11px] text-slate-400" }, "Analyse indicative : repos entre deux matchs inf\u00E9rieur \u00E0 25 min ou sup\u00E9rieur \u00E0 85 min. L'alternance peut imposer quelques exceptions.")),
                    React.createElement("div", { className: "text-xs space-y-1 max-h-48 overflow-auto" },
                        alternatePreview.moves.slice(0, 12).map((m, i) => React.createElement("p", { key: m.eventId + '-' + m.id + '-' + i, className: "border-b border-red-950 pb-1" },
                            React.createElement("strong", { className: "text-amber-200" }, m.category),
                            " \u00B7 ",
                            m.stage || 'Match',
                            " : ",
                            m.from,
                            " \u2192 ",
                            React.createElement("span", { className: "text-emerald-300" }, m.to))),
                        alternatePreview.moves.length > 12 && React.createElement("p", { className: "text-slate-400" },
                            "\u2026 et ",
                            alternatePreview.moves.length - 12,
                            " autres rencontres")),
                    React.createElement("div", { className: "flex flex-wrap gap-2" },
                        alternatePreview.moves.length > 0 && React.createElement("button", { type: "button", onClick: applyAlternation, disabled: alternationBusy, className: "bg-emerald-700 text-white rounded-lg px-4 py-2 font-bold text-xs disabled:opacity-50" }, "Confirmer l'alternance"),
                        React.createElement("button", { type: "button", onClick: () => setAlternatePreview(null), className: "bg-[#3b151d] text-white rounded-lg px-4 py-2 text-xs" }, "Annuler")))),
            conflictPairs.length > 0 && React.createElement("div", { role: "alert", className: "text-sm text-amber-200 bg-red-950/60 border border-amber-500/40 rounded-xl p-3 space-y-3" },
                React.createElement("p", null,
                    "\u26A0 ",
                    conflictPairs.length,
                    " conflit(s) de planning identifi\u00E9s (",
                    fieldConflicts.length,
                    " lignes concern\u00E9es)."),
                !isViewer && React.createElement("button", { type: "button", onClick: previewPlanningRepair, className: "bg-amber-500 text-[#210706] font-black text-xs px-3 py-2 rounded-lg" }, "\uD83D\uDEE0 Proposer des corrections"),
                React.createElement("div", { className: "space-y-2 text-xs" }, conflictPairs.slice(0, 8).map(([a, b], i) => React.createElement("div", { key: i, className: "rounded-lg border border-rose-700/30 bg-black/20 p-2" },
                    React.createElement("p", null,
                        React.createElement("strong", null, a.category),
                        " \u00B7 ",
                        a.kind === 'réservation' ? 'Réservation' : a.stage || 'Match',
                        " ",
                        a.startTime,
                        "\u2013",
                        a.endTime,
                        " (",
                        a.fieldName || 'Terrain',
                        ")"),
                    React.createElement("p", { className: "mt-1" },
                        "\u2194 ",
                        React.createElement("strong", null, b.category),
                        " \u00B7 ",
                        b.kind === 'réservation' ? 'Réservation' : b.stage || 'Match',
                        " ",
                        b.startTime,
                        "\u2013",
                        b.endTime,
                        " (",
                        b.fieldName || 'Terrain',
                        ")"),
                    !isViewer && React.createElement("div", { className: "mt-2 flex gap-2 flex-wrap" },
                        canAdjustEntry(a) && React.createElement("button", { type: "button", onClick: () => editPlanningEntry(a), className: "border border-amber-600/50 rounded px-2 py-1 text-amber-300" },
                            "Ajuster ",
                            a.category),
                        canAdjustEntry(b) && React.createElement("button", { type: "button", onClick: () => editPlanningEntry(b), className: "border border-amber-600/50 rounded px-2 py-1 text-amber-300" },
                            "Ajuster ",
                            b.category),
                        !canAdjustEntry(a) && !canAdjustEntry(b) && React.createElement("span", null, "Deux matchs d\u00E9j\u00E0 jou\u00E9s ou commenc\u00E9s : correction automatique interdite")))))),
            repairNotice && React.createElement("p", { role: "status", className: "text-xs text-amber-300 border border-amber-900 rounded-lg p-3" }, repairNotice),
            !isViewer && manualPlanningEdit && React.createElement("div", { className: "bg-[#1d0a0f] border border-amber-700/60 rounded-xl p-4 space-y-3" },
                React.createElement("div", { className: "flex justify-between items-center gap-2" },
                    React.createElement("h3", { className: "text-sm font-black text-amber-300" },
                        "\uD83D\uDEE0 Corriger un conflit \u2014 ",
                        manualPlanningEdit.category),
                    React.createElement("button", { type: "button", onClick: () => setManualPlanningEdit(null), className: "text-xs text-slate-300 border border-red-950 rounded px-2 py-1" }, "Fermer")),
                React.createElement("p", { className: "text-xs text-slate-300" },
                    manualPlanningEdit.kind === 'réservation' ? 'Réservation exclusive (tous les terrains)' : 'Rencontre',
                    " \u00B7 ",
                    manualPlanningEdit.duration,
                    " min. Le changement n'effacera aucun r\u00E9sultat."),
                React.createElement("div", { className: "grid grid-cols-1 sm:grid-cols-2 gap-3" },
                    React.createElement("label", { className: "text-xs text-slate-200" },
                        "Nouvelle heure",
                        React.createElement("input", { type: "time", value: manualPlanningEdit.startTime, onChange: e => setManualPlanningEdit(old => ({ ...old, startTime: e.target.value })), className: "mt-1 block w-full bg-black/40 text-white border border-red-900 rounded-lg p-2" })),
                    React.createElement("label", { className: "text-xs text-slate-200" },
                        "Terrain ",
                        manualPlanningEdit.kind === 'réservation' ? '(libellé du créneau)' : '',
                        React.createElement("select", { value: manualPlanningEdit.fieldId, onChange: e => setManualPlanningEdit(old => ({ ...old, fieldId: e.target.value })), className: "mt-1 block w-full bg-black/40 text-white border border-red-900 rounded-lg p-2" }, sharedFields.map(f => React.createElement("option", { key: f.id, value: f.id }, f.name))))),
                !editingTimeValid && React.createElement("p", { role: "alert", className: "text-xs text-rose-300" }, "Horaire invalide ou cr\u00E9neau d\u00E9passant minuit."),
                editingCollisions.length > 0 && React.createElement("div", { role: "alert", className: "text-xs text-rose-300" },
                    "\u26D4 ",
                    editingCollisions.length,
                    " conflit(s) sur ce cr\u00E9neau : ",
                    editingCollisions.slice(0, 4).map(x => x.category + ' ' + x.startTime + ' (' + (x.fieldName || 'Terrain') + ')').join(' ; '),
                    ". Choisis une autre heure ou un autre terrain."),
                React.createElement("button", { type: "button", disabled: !editingTimeValid || editingCollisions.length > 0, onClick: saveManualPlanningEdit, className: "bg-amber-500 text-black font-black text-xs px-4 py-2 rounded-lg disabled:opacity-40 disabled:cursor-not-allowed" }, "Enregistrer ce cr\u00E9neau")),
            !isViewer && repairPreview && React.createElement("div", { className: "bg-[#1d0a0f] border border-amber-700/50 rounded-xl p-4 space-y-3" },
                React.createElement("h3", { className: "text-sm font-black text-amber-300" }, "Proposition de correction \u2014 aucun score modifi\u00E9"),
                React.createElement("div", { className: "space-y-2 text-xs" }, repairPreview.moves.length ? repairPreview.moves.map((m, i) => React.createElement("div", { key: i, className: "border-b border-red-950 pb-2" },
                    React.createElement("strong", null,
                        m.category,
                        " \u00B7 ",
                        m.title),
                    " : ",
                    m.from,
                    " \u2192 ",
                    React.createElement("span", { className: "text-emerald-300" }, m.to))) : React.createElement("p", null, "Aucun d\u00E9placement automatique possible.")),
                repairPreview.unresolved.length > 0 && React.createElement("p", { className: "text-amber-200 text-xs" },
                    "\u26A0 ",
                    repairPreview.unresolved.length,
                    " conflit(s) restent \u00E0 corriger manuellement : rencontre d\u00E9j\u00E0 jou\u00E9e, cr\u00E9neau exclusif ou absence de place compatible. Utilise \u00AB Ajuster \u00BB dans la liste des conflits ci-dessus pour modifier directement une rencontre ou une r\u00E9servation."),
                React.createElement("div", { className: "flex flex-wrap gap-2" },
                    repairPreview.moves.length > 0 && React.createElement("button", { type: "button", onClick: applyPlanningRepair, className: "bg-emerald-700 text-white font-bold text-xs rounded-lg px-4 py-2" },
                        "Confirmer ",
                        repairPreview.moves.length,
                        " d\u00E9placement(s)"),
                    React.createElement("button", { type: "button", onClick: () => setRepairPreview(null), className: "bg-[#38151a] text-slate-200 text-xs rounded-lg px-4 py-2" }, "Annuler"))),
            busyEvents.length === 0 ? React.createElement("div", { className: "rounded-xl border border-red-950 p-5 text-slate-400 text-sm" }, "Aucun match pr\u00E9vu ce jour.") :
                React.createElement("div", { className: "csv-mobile-scroll overflow-x-auto rounded-xl border border-red-950", role: "region", "aria-label": "Tableau du planning partag\u00E9", tabIndex: "0" },
                    React.createElement("table", { className: "w-full text-left text-xs sm:text-sm" },
                        React.createElement("thead", { className: "bg-[#2c0b12] text-amber-300" },
                            React.createElement("tr", null,
                                React.createElement("th", { className: "p-3" }, "Heure"),
                                React.createElement("th", { className: "p-3" }, "Terrain"),
                                React.createElement("th", { className: "p-3" }, "Cat\u00E9gorie"),
                                React.createElement("th", { className: "p-3" }, "Match / Cr\u00E9neau"),
                                React.createElement("th", { className: "p-3" }, "\u00C9tat"))),
                        React.createElement("tbody", { className: "divide-y divide-red-950" }, busyEvents.map((m, i) => {
                            var _a;
                            const data = eventData(catalog.find(e => e.id === m.eventId));
                            const teamName = id => { var _a; return ((_a = (data.teams || []).find(t => t.id === id)) === null || _a === void 0 ? void 0 : _a.name) || 'À déterminer'; };
                            return React.createElement("tr", { key: m.eventId + '-' + m.id + '-' + i, className: fieldConflicts.includes(m) ? 'bg-rose-950/30' : 'bg-[#13080a]' },
                                React.createElement("td", { className: "p-3 whitespace-nowrap font-mono" },
                                    m.startTime,
                                    "\u2013",
                                    m.endTime),
                                React.createElement("td", { className: "p-3" }, m.fieldName || ((_a = sharedFields.find(f => f.id === m.fieldId)) === null || _a === void 0 ? void 0 : _a.name) || 'Terrain'),
                                React.createElement("td", { className: "p-3 font-bold text-amber-300" }, m.category),
                                React.createElement("td", { className: "p-3" }, m.kind === 'réservation' ? '🔒 ' + (m.title || 'Réservé') : teamName(m.team1Id) + ' – ' + teamName(m.team2Id)),
                                React.createElement("td", { className: "p-3" }, m.kind === 'réservation' || m.exclusive ? '🔒 Exclusif' : m.status === 'finished' ? 'Terminé' : 'Prévu'));
                        })))),
            !isViewer && React.createElement("div", { className: "border border-red-950 rounded-lg p-3 text-xs text-slate-400" }, "Pour modifier un horaire, ouvre la cat\u00E9gorie concern\u00E9e puis l\u2019onglet \u00AB Matchs \u00BB. La r\u00E9servation d\u2019une finale bloque tous les terrains du m\u00EAme jour.")) : React.createElement(React.Fragment, null,
            isViewer && !current && netOnline && !catalogSynced && (hubStatus === 'loading' || hubStatus === 'online') &&
                React.createElement("main", { role: "status", className: "max-w-xl mx-auto px-4 py-14 text-center text-sm text-amber-200" }, "\u23F3 Chargement des journ\u00E9es publi\u00E9es\u2026"),
            isViewer && !current && !(netOnline && !catalogSynced && (hubStatus === 'loading' || hubStatus === 'online')) && React.createElement("main", { className: "max-w-xl mx-auto px-4 py-14 text-center space-y-4", role: "status" },
                React.createElement("div", { className: "text-5xl" }, "\uD83D\uDCC5"),
                React.createElement("h2", { className: "text-xl font-black text-amber-300" }, "Programme non disponible"),
                React.createElement("p", { className: "text-slate-300 text-sm" }, viewerDay
                    ? `La journée du ${csvReadableDay(viewerDay)} n'est pas encore publiée, ou ne comporte pas de tournoi accessible.`
                    : 'Aucune journée de tournoi n’est actuellement publiée.'),
                React.createElement("p", { className: "text-xs text-slate-500" }, "Reviens lorsque les organisateurs auront publi\u00E9 le calendrier."),
                CSV_HOME_MODE !== 'spectator' && React.createElement("button", { type: "button", onClick: () => { setShellLoginOpen(true); setShellLoginError(''); }, className: "min-h-[44px] rounded-lg border border-amber-900 px-4 py-2 text-xs text-amber-200" }, "\uD83D\uDD12 Acc\u00E8s organisateur")),
            !hubIsEditor && !current && shellLoginOpen && React.createElement("div", { className: "fixed inset-0 z-[220] bg-black/90 flex items-center justify-center p-4" },
                React.createElement("section", { role: "dialog", "aria-modal": "true", "aria-label": "Connexion organisateur", className: "w-full max-w-sm rounded-2xl border border-amber-600/70 bg-[#18080e] p-5 space-y-3 shadow-2xl max-h-[90dvh] overflow-y-auto" },
                    React.createElement("div", { className: "flex justify-between gap-2" },
                        React.createElement("h2", { className: "font-black text-amber-300" }, "\uD83D\uDD12 Acc\u00E8s organisateur"),
                        React.createElement("button", { type: "button", onClick: () => { setShellLoginOpen(false); setOrganizerLinkPending(false); }, "aria-label": "Fermer", className: "text-slate-300 px-2" }, "\u2715")),
                    React.createElement("p", { className: "text-xs text-slate-300" }, "Cette journ\u00E9e est masqu\u00E9e. Identifie-toi pour g\u00E9rer les tournois."),
                    React.createElement("label", { className: "block text-xs text-amber-200" },
                        "Code PIN du tournoi",
                        React.createElement("input", { type: "password", autoComplete: "off", maxLength: "8", value: shellPin, onChange: e => setShellPin(e.target.value), onKeyDown: e => { if (e.key === 'Enter')
                                verifyShellOrganizer('pin'); }, className: "mt-1 w-full min-h-[44px] bg-black border border-amber-900 rounded-lg px-3 text-white" })),
                    React.createElement("button", { type: "button", disabled: shellLoginBusy, onClick: () => verifyShellOrganizer('pin'), className: "w-full min-h-[44px] bg-amber-500 text-black rounded-lg font-bold disabled:opacity-50" }, "Valider le PIN"),
                    React.createElement("div", { className: "border-t border-amber-900/50 pt-3 space-y-2" },
                        React.createElement("p", { className: "text-xs text-emerald-200" }, "Ou connexion Firebase organisateur"),
                        React.createElement("input", { type: "email", autoComplete: "username", placeholder: "E-mail Firebase", value: shellEmail, onChange: e => setShellEmail(e.target.value), className: "w-full min-h-[44px] bg-black border border-amber-900 rounded-lg px-3 text-white" }),
                        React.createElement("input", { type: "password", autoComplete: "current-password", placeholder: "Mot de passe Firebase", value: shellPassword, onChange: e => setShellPassword(e.target.value), className: "w-full min-h-[44px] bg-black border border-amber-900 rounded-lg px-3 text-white" }),
                        React.createElement("button", { type: "button", disabled: shellLoginBusy, onClick: () => verifyShellOrganizer('firebase'), className: "w-full min-h-[44px] bg-emerald-700 text-white font-bold rounded-lg disabled:opacity-50" }, "Connexion Firebase")),
                    shellLoginError && React.createElement("p", { role: "alert", className: "text-xs text-rose-300" }, shellLoginError),
                    React.createElement("p", { className: "text-[10px] text-slate-400" }, "Le PIN est une protection d'interface ; seules des r\u00E8gles Firebase adapt\u00E9es prot\u00E8gent les donn\u00E9es."))),
            isViewer && current && !netOnline && !csvCachedTournament(current.id) && React.createElement("main", { role: "alert", className: "max-w-lg mx-auto text-center p-8 space-y-2" },
                React.createElement("p", { className: "text-xl text-amber-300" }, "\uD83D\uDCF4 Calendrier non disponible hors connexion"),
                React.createElement("p", { className: "text-sm text-slate-300" }, "Ouvre une premi\u00E8re fois cette journ\u00E9e avec Internet pour enregistrer ses matchs sur cet appareil.")),
            isViewer && current && !((!netOnline || hubStatus === 'error') && csvCachedTournament(current.id)) && (hubStatus === 'loading' || (hubStatus === 'online' && !loadedDocs[current.id])) && React.createElement("div", { role: "status", className: "max-w-lg mx-auto text-center text-amber-200 text-sm p-8" }, "\u23F3 Chargement du calendrier de cette journ\u00E9e\u2026"),
            isViewer && current && hubStatus === 'error' && !csvCachedTournament(current.id) && React.createElement("div", { role: "alert", className: "max-w-lg mx-auto text-center text-rose-200 text-sm p-8" }, "Connexion aux r\u00E9sultats indisponible. V\u00E9rifie ta connexion Internet et actualise la page."),
            tournamentView));
}
// V7.4 — Résumé public compact des matchs (ne déclenche aucune écriture).
// V7.4 — Fiche « Mon équipe » avec résultats et classement.
// V7.4 — Affichage TV dédié, lecture seule, rafraîchi par le flux Firebase existant.
function CsvTvBoard({ tournament, matches, teams, onClose }) {
    const club = id => teams.find(t=>t.id===id)||{name:'À déterminer'};
    const list = matches.filter(m=>m.status==='live').concat(matches.filter(m=>m.status!=='finished'&&m.status!=='live')
        .slice().sort((a,b)=>String(a.startTime||'99:99').localeCompare(String(b.startTime||'99:99')))).slice(0,8);
    const latest=matches.filter(m=>m.status==='finished').slice().reverse().slice(0,5);
    const fixture = m => React.createElement('div',{className:'csv-v74-tv-fixture',key:m.id},
        React.createElement('small',null,(m.startTime||'--:--')+' · '+(m.fieldName||'Terrain')),
        React.createElement('div',null,
            React.createElement('span',{className:'csv-v74-club'},
                React.createElement(CsvTeamLogo,{team:club(m.team1Id),size:32}),
                React.createElement('span',null,club(m.team1Id).name)),
            React.createElement('strong',null,m.score1!=null&&m.score2!=null?m.score1+' – '+m.score2:m.status==='live'?'● LIVE':'VS'),
            React.createElement('span',{className:'csv-v74-club csv-v74-club-away'},
                React.createElement('span',null,club(m.team2Id).name),
                React.createElement(CsvTeamLogo,{team:club(m.team2Id),size:32}))));
    return React.createElement('section',{className:'csv-v74-tv-board',role:'dialog','aria-modal':true,'aria-label':'Écran TV des matchs'},
        React.createElement('div',{className:'csv-v74-tv-top'},
            React.createElement('div',null,React.createElement('h1',null,'⚽ TOURNOI'),React.createElement('p',null,'Le football se vit ici · '+tournament.category)),
            React.createElement('button',{type:'button',onClick:onClose,'aria-label':'Fermer écran TV'},'✕ Fermer')),
        React.createElement('div',{className:'csv-v74-tv-columns'},
            React.createElement('article',null,
                React.createElement('h2',null,'🟢 En direct & prochains matchs'),
                list.length?list.map(fixture):React.createElement('p',null,'Aucun match en cours ou à venir.')),
            React.createElement('article',null,
                React.createElement('h2',null,'🏁 Derniers résultats'),
                latest.length?latest.map(fixture):React.createElement('p',null,'Résultats à venir.'))));
}
function CsvTeamOverview({ team, teams, matches, config, groups }) {
    if (!team) return null;
    const group = team.group || (groups && groups[0]) || 'Poule A';
    const ranking = standingsFor(teams, matches, group, config);
    const position = ranking.findIndex(r => r.team.id === team.id);
    const row = position >= 0 ? ranking[position] : null;
    const total = sortedMatchesForTeam(matches, team.id);
    return React.createElement('section', { className: 'csv-v74-team-summary' },
        React.createElement('div',{className:'csv-v74-team-name'},
            React.createElement(CsvTeamLogo,{team,size:56}),
            React.createElement('div',null,
                React.createElement('h3',null,team.name),
                React.createElement('p',null,group+(position >= 0 ? ' · '+(position+1)+'e au classement' : '')))),
        React.createElement('div',{className:'csv-v74-mini-metrics'},
            [['Joués',row ? row.played : 0],['Points',row ? row.points : '—'],
             ['Buts',row ? row.gf : 0],['Diff.',row ? row.gd : 0]].map(([label,value]) =>
                React.createElement('div',{key:label},
                    React.createElement('strong',null,value),
                    React.createElement('small',null,label)))),
        React.createElement('p',{className:'csv-v74-muted'},
            total.length+' matchs · '+total.filter(m=>m.status==='finished').length+' terminés · '
            +total.filter(m=>m.status==='live').length+' en direct'));
}
// V7.4 — Accueil premium relié aux véritables matchs et équipes, sans score fictif.
function CsvVisualHome({ tournament, matches, teams, fields, config, onNavigate, onChooseTeam }) {
    const club = id => teams.find(t=>t.id===id) || {name:'À déterminer',color:'#64748b'};
    const live = matches.filter(m=>m.status==='live');
    const upcoming = matches.filter(m=>m.status!=='live'&&m.status!=='finished').slice()
        .sort((a,b)=>String(a.startTime||'99:99').localeCompare(String(b.startTime||'99:99')));
    const finished = matches.filter(m=>m.status==='finished').slice().reverse();
    const matchLine = (m,index) => React.createElement('div',{className:'csv-v74-fixture',key:m.id||index},
        React.createElement('span',{className:'csv-v74-fixture-details'},(m.startTime||'--:--')+' · '+(m.fieldName||'Terrain')),
        React.createElement('div',{className:'csv-v74-fixture-main'},
            React.createElement('span',{className:'csv-v74-club'},
                React.createElement(CsvTeamLogo,{team:club(m.team1Id),size:28}),
                React.createElement('span',null,club(m.team1Id).name)),
            React.createElement('strong',null,m.score1!=null&&m.score2!=null?m.score1+' – '+m.score2:m.status==='live'?'LIVE':'VS'),
            React.createElement('span',{className:'csv-v74-club csv-v74-club-away'},
                React.createElement('span',null,club(m.team2Id).name),
                React.createElement(CsvTeamLogo,{team:club(m.team2Id),size:28}))));
    return React.createElement('section',{className:'csv-v74-home','aria-label':'Accueil du tournoi'},
        React.createElement('div',{className:'csv-v74-eyebrow'},'⚽ CS LA VERPILLIÈRE · '+(tournament.date||'')),
        React.createElement('div',{className:'csv-v74-hero'},
            React.createElement('div',null,
                React.createElement('h1',null,'Le football se vit ici.'),
                React.createElement('p',null,'Retrouvez tous les matchs, vos équipes et les résultats du tournoi '+tournament.category+'.')),
            React.createElement('span',{className:'csv-v74-tag'},tournament.category)),
        React.createElement('div',{className:'csv-v74-home-grid'},
            React.createElement('article',{className:'csv-v74-panel csv-v74-panel-feature'},
                React.createElement('div',{className:'csv-v74-panel-eyebrow'},
                    live.length ? '🟢 EN DIRECT · SCORES OFFICIELS' : '📅 PROCHAINS MATCHS · PROGRAMME OFFICIEL'),
                React.createElement('h2',null,'Les rencontres du moment'),
                React.createElement('p',null,'Scores et classements mis à jour pendant la journée.'),
                (live.length?live:upcoming).slice(0,2).map(matchLine),
                !live.length&&!upcoming.length&&React.createElement('p',{className:'csv-v74-muted'},'Aucun match en cours ou à venir.'),
                React.createElement('div',{className:'csv-v74-metrics'},
                    [['Équipes',teams.length],['Poules',new Set(teams.map(t=>t.group||'Poule A')).size],
                    ['Terrains',fields.length]].map(([label,count])=>React.createElement('div',{key:label},
                        React.createElement('strong',null,count),React.createElement('small',null,label)))),
                React.createElement('button',{type:'button',className:'csv-v74-link',onClick:()=>onNavigate('matches')},'Voir les matchs')),
            React.createElement('article',{className:'csv-v74-panel'},
                React.createElement('h2',null,'⏱ À venir'),
                upcoming.slice(0,4).map(matchLine),
                !upcoming.length&&React.createElement('p',{className:'csv-v74-muted'},'Aucune rencontre à venir.'),
                React.createElement('button',{type:'button',className:'csv-v74-link',onClick:()=>onNavigate('matches')},'Voir tout le programme →'))),
        React.createElement('div',{className:'csv-v74-home-grid csv-v74-secondary'},
            React.createElement('article',{className:'csv-v74-panel'},
                React.createElement('h2',null,'⭐ Suivez votre équipe'),
                React.createElement('p',null,'Horaires, terrains, scores et classement de votre club.'),
                React.createElement('button',{type:'button',className:'csv-v74-link',onClick:onChooseTeam},'Choisir mon équipe →'),
                React.createElement('h3',null,'🏁 Derniers résultats'),
                finished.slice(0,3).map(matchLine),
                !finished.length&&React.createElement('p',{className:'csv-v74-muted'},'Les résultats apparaîtront ici dès la fin des matchs.')),
            React.createElement('article',{className:'csv-v74-panel'},
                React.createElement('h2',null,'📍 Informations pratiques'),
                React.createElement('p',{className:'csv-v74-practical'},config.practicalInfo||'Bienvenue au Tournoi CSV ! Les informations pratiques seront annoncées par les organisateurs.'),
                React.createElement('h3',null,'🤝 Nos partenaires'),
                Array.isArray(config.sponsors)&&config.sponsors.length?React.createElement('div',{className:'csv-v74-sponsors'},
                    config.sponsors.map((sp,i)=>React.createElement('div',{key:i,className:'csv-v74-sponsor'},
                        csvSafeLogoUrl(sp.logoUrl)?React.createElement('img',{src:csvSafeLogoUrl(sp.logoUrl),alt:'',loading:'lazy',referrerPolicy:'no-referrer',onError:event=>{event.currentTarget.style.display='none';}}):null,
                        React.createElement('span',null,sp.name)))) :
                    React.createElement('p',{className:'csv-v74-muted'},'Les partenaires du tournoi seront présentés ici.'))));
}
// Phases finales par tour, dans l’ordre du tableau.
function CsvVisualFinals({ matches, teams, demo = false, onEditMatch }) {
    const rounds = matches.filter(m=>['Phase Finale Principale','Phase Finale'].includes(m.group)&&m.id!=='ko-bronze'&&!/3(?:ème|e)\s*\/\s*4/i.test(m.stage||''));
    const roundName = m => /huit/i.test(m.stage||'')?'Huitièmes':
        /quart/i.test(m.stage||'')?'Quarts':/demi/i.test(m.stage||'')?'Demi-finales':
        /final/i.test(m.stage||'')?'Grande finale':'Autres matchs';
    const names = ['Huitièmes','Quarts','Demi-finales','Autres matchs','Grande finale']
        .filter(name=>rounds.some(m=>roundName(m)===name));
    const club = (id,placeholder) => teams.find(t=>t.id===id)||{name:placeholder||'À déterminer',color:'#64748b'};
    const tile = m => React.createElement('div', { key: m.id, className: 'csv-v74-round-match' },
        React.createElement('span', { className: 'csv-v74-round-subtitle' },
            (m.stage || 'Match') + ' · ' + (m.startTime || '--:--')),
        [[m.team1Id, m.placeholder1, m.score1, m.pens1], [m.team2Id, m.placeholder2, m.score2, m.pens2]]
            .map(([id, placeholder, score, penalties], i) =>
                React.createElement('div', { className: 'csv-v74-round-team', key: i },
                    React.createElement(CsvTeamLogo, { team: club(id, placeholder), size: 18 }),
                    React.createElement('span', { className: 'csv-v74-round-club-name' }, club(id, placeholder).name),
                    React.createElement('strong', null, score == null ? '–' :
                        penalties == null ? score : `${score} (${penalties} TAB)`))),
        onEditMatch && React.createElement('button', {
            type: 'button', className: 'csv-v74-final-edit',
            'aria-label': 'Ouvrir la feuille de match : ' + (m.stage || 'Match'),
            onClick: () => onEditMatch(m)
        }, 'Feuille de match'));
    const bronze=matches.find(m=>m.id==='ko-bronze'||/3(?:ème|e)\s*\/\s*4/i.test(m.stage||''));
    const secondaryPhases = [
        { group: 'Tournoi Consolante', label: 'Consolante' },
        { group: 'Tournoi Classement', label: 'Matchs de classement' }
    ];
    return React.createElement('section',{className:'csv-v74-final-visual'},
        React.createElement('h2',null,'🏆 La route vers la finale'),
        React.createElement('p',{className:'csv-v74-muted'},demo ? 'Exemple fictif · 8 équipes et 3 tours' : 'Les qualifications et résultats sont issus du calendrier officiel.'),
        (rounds.length || bronze) ? React.createElement('div',{className:'csv-v74-rounds',role:'region','aria-label':'Tableau des tours'},
            [...names.filter(name => name !== 'Grande finale'), ...(bronze ? ['3e place'] : []),
                ...names.filter(name => name === 'Grande finale')].map(name =>
                name === '3e place' ? React.createElement('div',{className:'csv-v74-round csv-v74-bronze',key:name},
                    React.createElement('h3',null,'🥉 Match pour la 3e place'),tile(bronze)) :
                    React.createElement('div',{className:'csv-v74-round',key:name},
                        React.createElement('h3',null,name),
                        rounds.filter(m=>roundName(m)===name).map(tile)))) :
            React.createElement('p',{className:'csv-v74-muted'},'Les phases finales seront affichées après programmation.'),
        secondaryPhases.map(({ group, label }) => {
            const fixtures = matches.filter(match => match.group === group)
                .sort((a, b) => (group === 'Tournoi Classement' ? csvPlacementStart(b) - csvPlacementStart(a) : 0) ||
                    (a.startTime || '99:99').localeCompare(b.startTime || '99:99'));
            return fixtures.length ? React.createElement('section', {
                key: group, className: 'csv-v74-ranking-matches', 'aria-label': label
            },
                React.createElement('h3', null, label),
                React.createElement('div', { className: 'csv-v74-ranking-grid' }, fixtures.map(tile))) : null;
        }));
}
function CsvFinalsExample() {
    const names = ['CSV La Verpillière', 'Étoile Bleue', 'Les Faucons', 'Racing du Parc',
        'Olympique des Collines', 'US des Pins', 'Les Aiglons', 'Sporting du Lac'];
    const teams = names.map((name, id) => ({ id: String(id), name, color: TEAM_COLORS[id % TEAM_COLORS.length] }));
    const matches = [
        ['q1', 'Quart de finale 1', '13:00', 0, 1, 3, 1],
        ['q2', 'Quart de finale 2', '13:00', 2, 3, 2, 0],
        ['q3', 'Quart de finale 3', '13:25', 4, 5, 2, 1],
        ['q4', 'Quart de finale 4', '13:25', 6, 7, 0, 1],
        ['d1', 'Demi-finale 1', '14:15', 0, 2, 2, 0],
        ['d2', 'Demi-finale 2', '14:15', 4, 7, 1, 2],
        ['ko-bronze', 'Match pour la 3e place', '15:00', 2, 4, 1, 2],
        ['ko-final', 'Grande Finale', '15:30', 0, 7, 2, 1]
    ].map(([id, stage, startTime, home, away, score1, score2]) => ({
        id, stage, startTime, team1Id: String(home), team2Id: String(away), score1, score2,
        status: 'finished', group: 'Phase Finale Principale'
    }));
    return React.createElement(CsvVisualFinals, { matches, teams, demo: true });
}
function CsvSpectatorSummary({ matches, teams, category }) {
    const club = id => (teams.find(t => t.id === id) || {}).name || 'À déterminer';
    const live = matches.filter(m => m.status === 'live');
    const upcoming = matches.filter(m => m.status !== 'live' && m.status !== 'finished')
        .slice().sort((a,b) => String(a.startTime || '99:99').localeCompare(String(b.startTime || '99:99')));
    const finished = matches.filter(m => m.status === 'finished').slice().reverse();
    const panels = [
        { title: '🟢 En direct et prochains matchs', rows: live.concat(upcoming).slice(0, 4) },
        { title: '🏁 Derniers résultats', rows: finished.slice(0, 4) }
    ];
    return React.createElement('section', { className: 'rounded-2xl border border-amber-700/50 bg-[#1b0a11] p-4 space-y-3', 'aria-label': 'Résumé du tournoi' },
        React.createElement('h2', { className: 'text-base font-black text-amber-300' }, '⚽ Le tournoi en direct · ' + category),
        React.createElement('div', { className: 'grid grid-cols-3 gap-2' },
            [['🟢 En direct',live.length],['📅 À venir',upcoming.length],['🏁 Terminés',finished.length]].map(([label,count]) =>
                React.createElement('div', { key:label, className:'rounded-xl bg-[#0b0304] p-3 text-center' },
                    React.createElement('p',{className:'text-[11px] text-slate-300'},label),
                    React.createElement('strong',{className:'text-2xl text-amber-300'},count)))),
        React.createElement('div', { className: 'grid grid-cols-1 md:grid-cols-2 gap-3' },
            panels.map(panel => React.createElement('div',{key:panel.title,className:'rounded-xl bg-[#0b0304] p-3 space-y-2'},
                React.createElement('h3',{className:'text-xs font-bold text-amber-300'},panel.title),
                panel.rows.length ? panel.rows.map(m => React.createElement('div',
                    {key:m.id,className:'flex flex-wrap justify-between gap-2 text-xs border-t border-red-950/50 pt-2'},
                    React.createElement('span',{className:'text-slate-300'},(m.startTime || '--:--')+' · '+(m.fieldName || 'Terrain')),
                    React.createElement('span',{className:'text-white font-bold'},club(m.team1Id)+' – '+club(m.team2Id)),
                    React.createElement('strong',{className:'text-amber-300'}, m.score1 != null && m.score2 != null ?
                        m.score1 + ' - ' + m.score2 : m.status === 'live' ? '● LIVE' : 'À venir'))) :
                    React.createElement('p',{className:'text-xs text-slate-500'},'Aucun match pour le moment.'))))
    );
}
function TournamentApp({ tournament, tournamentRecord, sharedFields, onFieldsChange, otherEvents, onTournamentUpdate, hubReady, hubIsEditor, onRoleChange, spectatorSection, organizerLinkPending, onOrganizerLinkHandled, onOpenDayEntry, onOpenPlanning, onOpenBackup, hubStatus, hubConflictsCount, requestedOrganizerTab, onOrganizerTabChange }) {
    var _a, _b, _c, _d;
    // Conserve l'onglet spectateur lors d'un changement de catégorie.
    const viewerTabStorageKey = 'csv_spectator_selected_tab_v74';
    const [savedActiveTab, setActiveTabState] = useState(() => {
        if (hubIsEditor) return requestedOrganizerTab || 'dashboard';
        try {
            const saved = sessionStorage.getItem(viewerTabStorageKey);
            return ['home', 'matches', 'teams', 'standings', 'bracket', 'finalStandings', 'stats'].includes(saved) ? saved : 'home';
        } catch (err) { return 'home'; }
    });
    const activeTab = ({
        team: 'myTeam', standings: 'standings', finals: 'bracket', program: 'matches'
    })[spectatorSection] || savedActiveTab;
    const setActiveTab = tab => {
        setActiveTabState(tab);
        if (!hubIsEditor) {
            try { sessionStorage.setItem(viewerTabStorageKey, tab); } catch (err) { }
        }
    };
    const previousEditorRole = useRef(hubIsEditor);
    useEffect(() => {
        if (previousEditorRole.current !== hubIsEditor) {
            previousEditorRole.current = hubIsEditor;
            setActiveTab(hubIsEditor ? (requestedOrganizerTab || 'dashboard') : 'matches');
        } else if (hubIsEditor && requestedOrganizerTab) {
            setActiveTab(requestedOrganizerTab);
        }
    }, [requestedOrganizerTab, hubIsEditor]);
    const chooseOrganizerTab = id => { setActiveTab(id); if (onOrganizerTabChange)
        onOrganizerTabChange(id); };
    // Le rôle appartient à la coque multi-tournois : une navigation ne le réinitialise jamais.
    const userRole = hubIsEditor ? 'editor' : 'viewer';
    const setUserRole = onRoleChange;
    const [isShareModalOpen, setIsShareModalOpen] = useState(false);
    const [csvTvMode, csvSetTvMode] = useState(false);
    const [copiedLinkType, setCopiedLinkType] = useState(null);
    const [cloudStatus, setCloudStatus] = useState('offline');
    const [cloudErrorMsg, setCloudErrorMsg] = useState('');
    const [firebaseModalOpen, setFirebaseModalOpen] = useState(false);
    const [firebaseConfigInput, setFirebaseConfigInput] = useState('');
    const [selectedQrType, setSelectedQrType] = useState('viewer');
    const [showPosterModal, setShowPosterModal] = useState(false);
    const [scheduleViewMode, setScheduleViewMode] = useState('chrono'); // 'chrono' | 'fields'
    const [mobileMatchFilter, setMobileMatchFilter] = useState('upcoming'); // À venir, en direct, terminés
    const [isCompactMatchScreen, setIsCompactMatchScreen] = useState(() => typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(max-width: 1279px)').matches : false);
    // Sur iPhone/iPad, les filtres s'appliquent aux deux vues du calendrier.
    // Sur ordinateur large, on garde la liste entière comme auparavant.
    useEffect(() => {
        if (!window.matchMedia)
            return;
        const mq = window.matchMedia('(max-width: 1279px)');
        const update = () => setIsCompactMatchScreen(mq.matches);
        update();
        if (mq.addEventListener) {
            mq.addEventListener('change', update);
            return () => mq.removeEventListener('change', update);
        }
        mq.addListener(update);
        return () => mq.removeListener(update);
    }, []);
    const [organizerMoreOpen, setOrganizerMoreOpen] = useState(false);
    const [viewerMoreOpen, setViewerMoreOpen] = useState(false);
    useEffect(() => { setOrganizerMoreOpen(false); setViewerMoreOpen(false); }, [activeTab, userRole]);
    const [adminPinModalOpen, setAdminPinModalOpen] = useState(false);
    const [pinInput, setPinInput] = useState('');
    const [pinError, setPinError] = useState('');
    const [secureLoginOpen, setSecureLoginOpen] = useState(false);
    const [secureEmail, setSecureEmail] = useState('');
    const [securePassword, setSecurePassword] = useState('');
    const [secureBusy, setSecureBusy] = useState(false);
    // CSV_V72_LOGOUT_MOBILE : veritable deconnexion Firebase depuis iPhone ou PC.
    const [csvLogoutBusy, setCsvLogoutBusy] = useState(false);
    const csvLogoutOrganizer = async () => {
        if (csvLogoutBusy || userRole !== 'editor') return;
        if (!window.confirm('Se deconnecter du compte organisateur sur cet appareil ?')) return;
        setCsvLogoutBusy(true);
        try {
            if (typeof firebase !== 'undefined' && firebase.apps.length) {
                await firebase.auth().signOut();
                await firebase.auth().signInAnonymously();
            }
            setUserRole('viewer');
            setActiveTab('matches');
            setSecurePassword('');
            setPinError('');
            if (CSV_HOME_MODE !== 'spectator') setAdminPinModalOpen(true);
            showToast('Compte organisateur deconnecte. Reconnexion necessaire pour modifier.');
        } catch (err) {
            window.alert('Deconnexion impossible : ' + (err.message || String(err)));
        } finally {
            setCsvLogoutBusy(false);
        }
    };
    const secureFirebaseLogin = async () => {
        if (secureBusy)
            return;
        setSecureBusy(true);
        setPinError('');
        try {
            if (!firebase.apps.length) {
                firebase.initializeApp(loadCloudConfig());
            }
            csvConnectLocalEmulators();
            const result = await firebase.auth().signInWithEmailAndPassword(secureEmail.trim(), securePassword);
            await result.user.reload();
            await result.user.getIdToken(true);
            if (!firebase.auth().currentUser.emailVerified)
                throw new Error('Adresse e-mail non vérifiée. Confirme l’e-mail du compte Firebase avant de réessayer.');
            if (!(await csvCheckOrganizerAccess(firebase.auth().currentUser)))
                throw new Error('Ce compte Firebase n’est pas autorisé à organiser les tournois.');
            setUserRole('editor');
            setAdminPinModalOpen(false);
            setSecurePassword('');
            showToast('Compte organisateur Firebase connecté.');
        }
        catch (err) {
            setPinError('Connexion Firebase : ' + ((err === null || err === void 0 ? void 0 : err.message) || String(err)));
        }
        finally {
            setSecureBusy(false);
        }
    };
    // Lien partagé « Organisateur » : demander le PIN au premier affichage.
    // Un lien « Spectateur » ne déclenche jamais cette fenêtre.
    useEffect(() => {
        if (organizerLinkPending && userRole !== 'editor') {
            setPinInput('');
            setPinError('');
            setAdminPinModalOpen(true);
            onOrganizerLinkHandled();
        }
    }, [organizerLinkPending, userRole, onOrganizerLinkHandled]);
    // Terrains communs à toutes les catégories, sans renumérotation des IDs.
    const fields = sharedFields;
    const setFields = onFieldsChange;
    const [newFieldName, setNewFieldName] = useState('');
    // Liste des équipes
    const [teams, setTeams] = useState(() => {
        if (tournamentRecord && Array.isArray(tournamentRecord.teams))
            return tournamentRecord.teams;
        try {
            const s = localStorage.getItem(tournamentStorageKey(tournament.id, 'teams'));
            return s ? JSON.parse(s) : (tournament.id === 'principal' ? DEMO_TEAMS : []);
        }
        catch {
            return tournament.id === 'principal' ? DEMO_TEAMS : [];
        }
    });
    const [newTeamName, setNewTeamName] = useState('');
    const [selectedColor, setSelectedColor] = useState(TEAM_COLORS[0]);
    const [teamScheduleModal, setSelectedTeamSchedule] = useState(null);
    const [viewerTeamId, setViewerTeamId] = useState(() => {
        try {
            return localStorage.getItem('cslv_viewer_team_' + tournament.id) || '';
        }
        catch (e) {
            return '';
        }
    });
    const [teamPickerOpen, setTeamPickerOpen] = useState(false);
    const csvOpenMyTeam = () => {
        // Un seul clic suffit lorsque le club est déjà mémorisé pour cette catégorie.
        const savedTeam = teams.find(t => t.id === viewerTeamId);
        if (savedTeam) {
            setSelectedTeamSchedule(savedTeam);
            setTeamPickerOpen(false);
        } else {
            setTeamPickerOpen(true);
        }
    };
    const inlineTeamSchedule = spectatorSection === 'team';
    const savedViewerTeam = teams.find(team => team.id === viewerTeamId);
    const selectedTeamSchedule = inlineTeamSchedule ? savedViewerTeam : teamScheduleModal;
    const [newPlayerInputs, setNewPlayerInputs] = useState({});
    useEffect(() => {
        try {
            localStorage.setItem('cslv_viewer_team_' + tournament.id, viewerTeamId);
        }
        catch (e) { }
    }, [viewerTeamId, tournament.id]);
    // Liste des matchs
    const [matches, setMatches] = useState(() => {
        if (tournamentRecord && Array.isArray(tournamentRecord.matches))
            return tournamentRecord.matches;
        try {
            const s = localStorage.getItem(tournamentStorageKey(tournament.id, 'matches'));
            return s ? JSON.parse(s) : [];
        }
        catch {
            return [];
        }
    });
    // Un match n'est « En direct » QUE lorsque son statut est passé à live
    // depuis la feuille de match organisateur ; jamais sur la seule heure théorique.
    const [csvFieldFilter, csvSetFieldFilter] = useState('all');
    const [csvGroupFilter, csvSetGroupFilter] = useState('all');
    const [csvSearch, csvSetSearch] = useState('');
    const calendarRounds = useMemo(() => csvCalendarRounds(matches), [matches]);
    const calendarLabel = match => csvCalendarLabel(match, calendarRounds.get(match.id));
    const visibleMatches = matches.filter(m => {
        if (userRole === 'viewer' && isCompactMatchScreen &&
            !(mobileMatchFilter === 'finished' ? m.status === 'finished'
                : mobileMatchFilter === 'live' ? m.status === 'live'
                    : m.status !== 'finished' && m.status !== 'live')) return false;
        if (csvFieldFilter !== 'all' && m.fieldId !== csvFieldFilter) return false;
        if (csvGroupFilter !== 'all' && m.group !== csvGroupFilter) return false;
        const needle = csvSearch.trim().toLocaleLowerCase('fr');
        if (needle && ![calendarLabel(m), m.group, m.fieldName,
            teams.find(t => t.id === m.team1Id)?.name,
            teams.find(t => t.id === m.team2Id)?.name].some(v => String(v || '').toLocaleLowerCase('fr').includes(needle))) return false;
        return true;
    });
    // Tri d'affichage uniquement, sans modifier les horaires ni les résultats enregistrés.
    const sortVisibleMatches = (a, b) => {
        const knockout = m => /phase finale/i.test(String(m.group || '')) ||
            /(?:quart|demi|finale|huitième|classement)/i.test(String(m.stage || '')) ||
            String(m.id || '').startsWith('ko-');
        if (userRole === 'editor') {
            const section = m => m.id === 'ko-final' || /^grande finale$/i.test(m.stage || '') ? 4 :
                m.id === 'ko-bronze' || /3(?:ème|e)\s*(?:\/\s*4|place)/i.test(m.stage || '') ? 3 :
                    csvPlacementStart(m) >= 5 ? 2 : knockout(m) ? 1 : 0;
            const phaseDiff = section(a) - section(b);
            if (phaseDiff) return phaseDiff;
            if (section(a) === 2) {
                const placementDiff = csvPlacementStart(b) - csvPlacementStart(a);
                if (placementDiff) return placementDiff;
            }
        }
        const minutes = m => /^\d{1,2}:\d{2}$/.test(String(m.startTime || ''))
            ? timeToMinutes(m.startTime) : Number.POSITIVE_INFINITY;
        const fieldOrder = m => {
            const index = fields.findIndex(field => field.id === m.fieldId);
            return index < 0 ? fields.length : index;
        };
        return minutes(a) - minutes(b) || (userRole === 'viewer' ? fieldOrder(a) - fieldOrder(b) : 0) ||
            String(a.fieldName || '').localeCompare(String(b.fieldName || ''), 'fr') ||
            String(a.id || '').localeCompare(String(b.id || ''), 'fr');
    };
    const [editingMatch, setEditingMatch] = useState(null);
    const [movingMatchId, setMovingMatchId] = useState(null);
    const [moveTargetId, setMoveTargetId] = useState('');
    const [moveFieldId, setMoveFieldId] = useState('');
    const [moveStartTime, setMoveStartTime] = useState('');
    const [moveMode, setMoveMode] = useState('swap');
    const [exclusiveWarning, setExclusiveWarning] = useState('');
    const [exclusiveSuggestion, setExclusiveSuggestion] = useState(null);
    const [showReservedSlotEditor, setShowReservedSlotEditor] = useState(false);
    const [reservedTitle, setReservedTitle] = useState('Finale');
    const [reservedStart, setReservedStart] = useState('16:00');
    const [reservedDuration, setReservedDuration] = useState(20);
    const [reservedFieldId, setReservedFieldId] = useState('');
    const [reservedAssignChoices, setReservedAssignChoices] = useState({});
    const [goalScorerName, setGoalScorerName] = useState('');
    const [goalTeamId, setGoalTeamId] = useState('');
    const [cardPlayerName, setCardPlayerName] = useState('');
    const [cardTeamId, setCardTeamId] = useState('');
    const [cardType, setCardType] = useState('yellow');
    const [notification, setNotification] = useState(null);
    const isRemoteUpdate = useRef(false);
    const dbRef = useRef(null);
    // État Chronomètre officiel (Admin)
    const [timerRunning, setTimerRunning] = useState(false);
    const [timerSeconds, setTimerSeconds] = useState(20 * 60);
    const [timerTotalMinutes, setTimerTotalMinutes] = useState(20);
    const [showTimerModal, setShowTimerModal] = useState(false);
    // État édition d'équipe (Nom)
    const [editingTeamNameModal, setEditingTeamNameModal] = useState(null);
    const [editTeamNameInput, setEditTeamNameInput] = useState('');
    const [config, setConfig] = useState(() => {
        if (tournamentRecord && tournamentRecord.config && Object.keys(tournamentRecord.config).length)
            return csvCleanPublicConfig(tournamentRecord.config);
        try {
            const s = localStorage.getItem(tournamentStorageKey(tournament.id, 'config'));
            return s ? csvCleanPublicConfig(JSON.parse(s)) : {
                name: tournament.id === 'principal' ? 'Tournoi du CS La Verpillière' : (tournament.title || ('Tournoi ' + tournament.category)),
                format: 'groups_knockout',
                numberOfGroups: 2,
                customGroups: ['Poule A', 'Poule B'],
                hasPlayoffs: true,
                hasConsolation: true,
                duration: 15,
                breakDuration: 5,
                startTime: '09:00',
                hasLunchBreak: true,
                lunchStart: '12:30',
                lunchEnd: '13:30',
                pointsWin: 3,
                pointsDraw: 1,
                pointsLoss: 0,
                qualifiersPerGroup: 2
            };
        }
        catch {
            return { name: tournament.id === 'principal' ? 'Tournoi du CS La Verpillière' : (tournament.title || ('Tournoi ' + tournament.category)), format: 'groups_knockout', numberOfGroups: 2, customGroups: ['Poule A', 'Poule B'], hasPlayoffs: true, hasConsolation: true, duration: 15, breakDuration: 5, startTime: '09:00', hasLunchBreak: true, lunchStart: '12:30', lunchEnd: '13:30', pointsWin: 3, pointsDraw: 1, pointsLoss: 0, qualifiersPerGroup: 2 };
        }
    });
    // État pour l'ajout d'une nouvelle poule personnalisée
    const [newCustomGroupName, setNewCustomGroupName] = useState('');
    // V7.4 — Renseignements publics, intégrés à la configuration existante.
    const csvSaveInfo = (field, value) => {
        if (userRole !== 'editor' || !csvHasOwnerSession() || !requireHub() || field !== 'practicalInfo') return;
        if (!dbRef.current || cloudStatus !== 'online') {
            showToast('Connexion Firebase nécessaire pour enregistrer les informations.', 'error'); return;
        }
        const cleanValue = String(value || '').slice(0, 1600);
        dbRef.current.collection('tournaments').doc(tournamentDocId(tournament.id))
            .set({ config: { practicalInfo: cleanValue }, updatedAt: new Date().toISOString() }, { merge: true })
            .then(() => showToast('Informations pratiques enregistrées.'))
            .catch(err => showToast('Informations non enregistrées : ' + err.message, 'error'));
    };
    const csvSaveSponsors = async rows => {
        if (userRole !== 'editor' || !csvHasOwnerSession() || !requireHub()) return;
        const sponsors = rows.slice(0, 20).map(row => ({
            name: row.name.trim().slice(0, 80),
            logoUrl: csvSafeLogoUrl(row.logoUrl || ''),
            url: /^https:\/\//i.test(row.url?.trim() || '') ? row.url.trim().slice(0, 250) : ''
        }));
        if (sponsors.some(sponsor => !sponsor.name) || rows.some(row => row.url?.trim() && !/^https:\/\//i.test(row.url.trim()))) {
            showToast('Vérifie les noms et les adresses HTTPS des partenaires.', 'error'); return;
        }
        if (!dbRef.current || cloudStatus !== 'online') {
            showToast('Connexion Firebase nécessaire pour enregistrer les partenaires.', 'error'); return;
        }
        try {
            await dbRef.current.collection('tournaments').doc(tournamentDocId(tournament.id))
                .set({ config: { sponsors }, updatedAt: new Date().toISOString() }, { merge: true });
            showToast('Partenaires enregistrés.');
        } catch (err) { showToast('Partenaires non enregistrés : ' + err.message, 'error'); }
    };
    const [csvPracticalDraft, csvSetPracticalDraft] = useState(() => config.practicalInfo || '');
    useEffect(() => { csvSetPracticalDraft(config.practicalInfo || ''); }, [config.practicalInfo]);
    const activeGroupNames = useMemo(() => {
        if (config.format === 'round_robin')
            return ['Poule Unique'];
        if (config.poolMode === 'two_large')
            return ['Poule A', 'Poule B'];
        if (config.autoGroups === true) {
            const sizes = configuredPoolSizes(teams.length, config);
            if (sizes)
                return sizes.map((_, i) => alphabetPoolName(i));
        }
        if (config.customGroups && config.customGroups.length)
            return config.customGroups;
        const n = Math.min(8, Math.max(2, Number(config.numberOfGroups) || 2));
        return Array.from({ length: n }, (_, i) => alphabetPoolName(i));
    }, [config.format, config.autoGroups, config.customGroups, config.numberOfGroups, config.poolMode, teams.length]);
    const showToast = (message, type = 'success') => {
        setNotification({ message, type });
        setTimeout(() => setNotification(null), 3200);
    };
    const getTeam = (id) => teams.find(t => t.id === id) || { name: 'En attente', color: '#64748B', players: [] };
    // Assigner ou changer librement une équipe de poule
    const handleAssignTeamToGroup = (teamId, targetGroup) => {
        // Le calendrier général doit être connu avant toute modification.
        if (!requireHub()) return;
        if (!activeGroupNames.includes(targetGroup) || !teams.some(t => t.id === teamId))
            return;
        const oldTeam = teams.find(t => t.id === teamId);
        if (oldTeam.group === targetGroup)
            return;
        // Une nouvelle poule ne doit pas être enregistrée avec un ancien calendrier
        // qui contient déjà des résultats : il deviendrait incohérent.
        if (matches.some(csvMatchHasProtectedData)) {
            showToast('Déplacement bloqué : le tournoi possède des résultats ou événements. Conserve les poules et corrige le planning match par match.', 'error');
            return;
        }
        // Compléter les affectations encore absentes sans déplacer les choix existants.
        // Les premiers calendriers peuvent ne pas enregistrer le champ group.
        const capacities = configuredPoolSizes(teams.length, config);
        const counts = Object.fromEntries(activeGroupNames.map(g => [g, teams.filter(t => t.group === g).length]));
        const withGroups = teams.map(t => {
            if (activeGroupNames.includes(t.group))
                return t;
            const selected = activeGroupNames.find((g, i) => { var _a; return counts[g] < ((_a = capacities === null || capacities === void 0 ? void 0 : capacities[i]) !== null && _a !== void 0 ? _a : Infinity); }) || activeGroupNames[0];
            counts[selected]++;
            return { ...t, group: selected };
        });
        const nextTeams = withGroups.map(t => t.id === teamId ? { ...t, group: targetGroup } : t);
        // Une répartition manuelle peut provisoirement avoir 3/5 équipes.
        // On n'efface ni ne remplace jamais les choix de l'organisateur.
        const sizes = configuredPoolSizes(nextTeams.length, config);
        const balanced = config.format === 'round_robin' || (sizes &&
            activeGroupNames.length === sizes.length &&
            activeGroupNames.every((g, i) => nextTeams.filter(t => t.group === g).length === sizes[i]));
        if (!balanced) {
            // Répartition provisoire autorisée, sans toucher au calendrier existant.
            setTeams(nextTeams);
            broadcastUpdate(config, fields, nextTeams, matches);
            showToast('Équipe déplacée. Équilibre les poules avant de régénérer.', 'error');
            return;
        }
        if (matches.length) {
            // Une SEULE écriture, après validation et génération du nouveau calendrier.
            // Si la génération échoue, l'ancien état reste intact.
            generateSchedule(nextTeams, true);
            return;
        }
        setTeams(nextTeams);
        broadcastUpdate(config, fields, nextTeams, matches);
        showToast('Équipe déplacée : tu peux générer le calendrier.');
    };
    // Ajouter une nouvelle poule libre
    const handleAddCustomGroup = () => {
        if (matches.length) {
            showToast('Poule non ajoutée : un calendrier existe déjà. Réinitialise-le d’abord si nécessaire.', 'error');
            return;
        }
        if (!newCustomGroupName.trim())
            return;
        const grp = newCustomGroupName.trim();
        if (activeGroupNames.some(g => g.toLocaleLowerCase('fr') === grp.toLocaleLowerCase('fr'))) {
            showToast('Cette poule existe déjà', 'error');
            return;
        }
        const updated = [...activeGroupNames, grp];
        const newCfg = { ...config, autoGroups: false, customGroups: updated, numberOfGroups: updated.length };
        setConfig(newCfg);
        setNewCustomGroupName('');
        broadcastUpdate(newCfg, fields, teams, matches);
        showToast(`Poule "${grp}" créée avec succès !`);
    };
    // Supprimer une poule
    const handleRemoveCustomGroup = (groupToRemove) => {
        if (matches.length) {
            showToast('Suppression bloquée : un calendrier existe. Les rencontres seraient incohérentes.', 'error');
            return;
        }
        if (activeGroupNames.length <= 1) {
            showToast('Conservez au moins 1 poule', 'error');
            return;
        }
        const updated = activeGroupNames.filter(g => g !== groupToRemove);
        const fallback = updated[0];
        const updatedTeams = teams.map(t => t.group === groupToRemove ? { ...t, group: fallback } : t);
        const newCfg = { ...config, autoGroups: false, customGroups: updated, numberOfGroups: updated.length };
        setConfig(newCfg);
        setTeams(updatedTeams);
        broadcastUpdate(newCfg, fields, updatedTeams, matches);
        showToast(`Poule "${groupToRemove}" retirée`);
    };
    // Renommer une poule
    const handleRenameGroup = (oldName, newName) => {
        if (!newName || !newName.trim() || oldName === newName.trim())
            return;
        const fresh = newName.trim();
        if (activeGroupNames.some(g => g !== oldName && g.toLocaleLowerCase('fr') === fresh.toLocaleLowerCase('fr'))) {
            showToast('Ce nom de poule existe déjà.', 'error');
            return;
        }
        const updatedGroups = activeGroupNames.map(g => g === oldName ? fresh : g);
        const updatedTeams = teams.map(t => t.group === oldName ? { ...t, group: fresh } : t);
        const updatedMatches = matches.map(m => m.group === oldName ? { ...m, group: fresh } : m);
        const newCfg = { ...config, autoGroups: false, customGroups: updatedGroups };
        setConfig(newCfg);
        setTeams(updatedTeams);
        setMatches(updatedMatches);
        broadcastUpdate(newCfg, fields, updatedTeams, updatedMatches);
        showToast(`Poule renommée en "${fresh}" !`);
    };
    // Gestion du compte à rebours du Chronomètre
    useEffect(() => {
        let interval = null;
        if (timerRunning) {
            interval = setInterval(() => {
                setTimerSeconds(prev => {
                    if (prev <= 1) {
                        setTimerRunning(false);
                        try {
                            const synth = new Tone.Synth().toDestination();
                            synth.triggerAttackRelease("C5", "0.4");
                            setTimeout(() => synth.triggerAttackRelease("G5", "0.8"), 450);
                        }
                        catch (e) { }
                        showToast('⏱ Fin du temps réglementaire !', 'success');
                        return 0;
                    }
                    return prev - 1;
                });
            }, 1000);
        }
        return () => { if (interval)
            clearInterval(interval); };
    }, [timerRunning]);
    // Chaque catégorie dispose de son propre stockage ; le tournoi historique conserve ses clés.
    const initialLocalSync = useRef(true);
    useEffect(() => {
        // Au montage (retour de « Saisie journée »), ne pas réinjecter des
        // anciennes valeurs React dans le catalogue et le cache du tournoi.
        // Les snapshots distants sont également gérés par l'écouteur Firestore.
        if (initialLocalSync.current) {
            initialLocalSync.current = false;
            return;
        }
        if (isRemoteUpdate.current)
            return;
        try {
            localStorage.setItem(tournamentStorageKey(tournament.id, 'config'), JSON.stringify(csvCleanPublicConfig(config)));
            localStorage.setItem(tournamentStorageKey(tournament.id, 'teams'), JSON.stringify(teams));
            localStorage.setItem(tournamentStorageKey(tournament.id, 'matches'), JSON.stringify(matches));
            onTournamentUpdate(tournament.id, { config: csvCleanPublicConfig(config), teams, matches });
        }
        catch (e) {
            console.warn('Sauvegarde locale', e);
        }
    }, [config, teams, matches, tournament.id, onTournamentUpdate]);
    // Synchronisation Firebase en temps réel
    useEffect(() => {
        let unsubscribe = null;
        async function setupCloud() {
            // TEST LOCAL : ignorer les liens cloud et la configuration Chrome.
      const fbConfig = loadCloudConfig();
      if (!fbConfig || !fbConfig.apiKey || !fbConfig.projectId) {
                setCloudStatus('offline');
                return;
            }
            try {
                if (!firebase.apps.length) {
                    firebase.initializeApp(fbConfig);
                }
                csvConnectLocalEmulators();
                const db = firebase.firestore();
                dbRef.current = db;
                try {
                    await csvEnsureFirebaseAuth();
                }
                catch (authErr) { }
                const docRef = db.collection('tournaments').doc(tournamentDocId(tournament.id));
                unsubscribe = docRef.onSnapshot(docSnap => {
                    if (docSnap.exists) {
                        const data = docSnap.data();
                        isRemoteUpdate.current = true;
                        if (data.config)
                            setConfig(csvCleanPublicConfig(data.config));
                        // Les terrains sont gérés dans le catalogue commun.
                        if (data.teams)
                            setTeams(data.teams);
                        if (data.matches)
                            setMatches(data.matches);
                        try {
                            if (data.config)
                                localStorage.setItem(tournamentStorageKey(tournament.id, 'config'), JSON.stringify(csvCleanPublicConfig(data.config)));
                            if (data.teams)
                                localStorage.setItem(tournamentStorageKey(tournament.id, 'teams'), JSON.stringify(data.teams));
                            if (data.matches)
                                localStorage.setItem(tournamentStorageKey(tournament.id, 'matches'), JSON.stringify(data.matches));
                        }
                        catch (e) {
                            console.warn('Cache tournoi', e);
                        }
                        setTimeout(() => { isRemoteUpdate.current = false; }, 300);
                    }
                    setCloudStatus('online');
                    setCloudErrorMsg('');
                }, err => {
                    console.warn("Firestore listener:", err);
                    setCloudStatus('error');
                    setCloudErrorMsg(err.message || 'Erreur d\'accès');
                });
            }
            catch (err) {
                setCloudStatus('error');
                setCloudErrorMsg(err.message);
            }
        }
        setupCloud();
        return () => { if (unsubscribe)
            unsubscribe(); };
    }, [tournament.id]);
    // Émission des mises à jour vers le Cloud
    const broadcastUpdate = (newConfig, newFields, newTeams, newMatches, auditEvent = null, scoreUpdate = false) => {
        // Garde-fou ergonomique : le contrôle véritable reste dans les règles Firestore.
        if (userRole !== 'editor' || !csvIsApprovedOrganizer(firebase.apps.length ? firebase.auth().currentUser : null)) {
            showToast('Écriture refusée : connexion organisateur autorisée requise.', 'error');
            return;
        }
        if (auditEvent)
            csvRecordLocalAudit(tournament.id, auditEvent);
        if (!dbRef.current || cloudStatus !== 'online') {
            showToast('Sauvegarde locale uniquement : Firebase est indisponible. Ne ferme pas la page avant vérification.', 'error');
            return;
        }
        if (!isRemoteUpdate.current) {
            try {
                const clean = (obj) => JSON.parse(JSON.stringify(obj, (k, v) => v === undefined ? null : v));
                const payload = {
                    ...((!scoreUpdate || csvHasOwnerSession()) ? {
                        config: clean(csvCleanPublicConfig(newConfig || config)),
                        fields: clean(newFields || fields),
                        teams: clean(newTeams || teams)
                    } : {}),
                    matches: clean(newMatches || matches),
                    updatedAt: new Date().toISOString()
                };
                if (auditEvent)
                    payload.auditLog = firebase.firestore.FieldValue.arrayUnion(auditEvent);
                dbRef.current.collection('tournaments').doc(tournamentDocId(tournament.id)).set(payload, { merge: true }).catch(e => {
                    console.error('Cloud push error:', e);
                    showToast('Enregistrement Firebase refusé. Vérifie ta connexion organisateur sécurisée.', 'error');
                });
            }
            catch (err) {
                console.error("Clean error:", err);
            }
        }
    };
    const timeToMinutes = (timeStr) => {
        if (!timeStr)
            return 0;
        const [h, m] = timeStr.split(':').map(Number);
        return (h || 0) * 60 + (m || 0);
    };
    const minutesToTime = (totalMinutes) => {
        const mins = Math.max(0, Math.floor(totalMinutes));
        const h = Math.floor(mins / 60) % 24;
        const m = mins % 60;
        return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    };
    // Réinitialiser le calendrier (scores & matchs uniquement)
    const handleResetScheduleOnly = () => {
        if (!requireHub()) return;
        // Pas de remise à zéro si la session organisateur ne permet pas l'écriture.
        if (userRole !== 'editor' || !csvIsApprovedOrganizer(firebase.apps.length ? firebase.auth().currentUser : null)) {
            showToast('Réinitialisation refusée : connexion organisateur requise.', 'error');
            return;
        }
        const protectedCount = matches.filter(csvMatchHasProtectedData).length;
        if (!csvConfirmDestructiveReset('schedule', protectedCount)) return;
        setMatches([]);
        broadcastUpdate(config, fields, teams, []);
        showToast('Calendrier réinitialisé. Vérifie la synchronisation Firebase.');
    };
    // Réinitialiser l'ensemble du tournoi (Équipes + Matchs)
    const handleResetWholeTournament = () => {
        if (!requireHub()) return;
        if (userRole !== 'editor' || !csvIsApprovedOrganizer(firebase.apps.length ? firebase.auth().currentUser : null)) {
            showToast('Réinitialisation refusée : connexion organisateur requise.', 'error');
            return;
        }
        const protectedCount = matches.filter(csvMatchHasProtectedData).length;
        if (!csvConfirmDestructiveReset('whole', protectedCount)) return;
        setMatches([]);
        setTeams([]);
        broadcastUpdate(config, fields, [], []);
        showToast('Tournoi réinitialisé. Vérifie la synchronisation Firebase.');
    };
    // Créneaux exclusifs : blocs vides et matchs seuls sur tous les terrains.
    // Matchs des autres catégories organisées à la même date.
    const externalMatches = otherEvents.flatMap(e => (e.matches || []).map(m => {
        var _a;
        return ({
            ...m, _eventId: e.id, _eventCategory: e.category,
            _rotationMinutes: rotationMinutes((_a = e.config) === null || _a === void 0 ? void 0 : _a.breakDuration)
        });
    }));
    const matchPause = rotationMinutes(config.breakDuration);
    const pauseAfterMatch = match => match._rotationMinutes ?? matchPause;
    const externalReservations = otherEvents.flatMap(e => ((e.config && e.config.reservedSlots) || []).map(r => ({ ...r, _eventCategory: e.category })));
    const foreignFieldConflict = (match, others = externalMatches) => others.find(m => m.startTime && m.endTime && match.startTime && match.endTime &&
        (m.fieldId === match.fieldId || m.exclusive || match.exclusive) &&
        timeToMinutes(match.startTime) < timeToMinutes(m.endTime) &&
        timeToMinutes(m.startTime) < timeToMinutes(match.endTime));
    const foreignReservedConflict = (match) => externalReservations.some(slot => match.startTime && match.endTime &&
        timeToMinutes(match.startTime) < timeToMinutes(slot.endTime) &&
        timeToMinutes(slot.startTime) < timeToMinutes(match.endTime));
    const foreignScheduleConflict = (scheduled, changedIds = null) => scheduled.some(m => (!changedIds || changedIds.includes(m.id)) && m.startTime && m.endTime &&
        (foreignFieldConflict(m) || foreignReservedConflict(m)));
    const requireHub = () => {
        if (hubReady)
            return true;
        showToast('Synchronisation du planning général en cours. Réessaie après son chargement.', 'error');
        return false;
    };
    // Stockés dans config pour bénéficier des sauvegardes locales et de Firebase existants.
    const reservedSlots = Array.isArray(config.reservedSlots) ? config.reservedSlots : [];
    const timesOverlap = (aStart, aEnd, bStart, bEnd) => timeToMinutes(aStart) < timeToMinutes(bEnd) && timeToMinutes(bStart) < timeToMinutes(aEnd);
    const isInsideReservedSlot = (m, slots = reservedSlots) => slots.some(slot => m.startTime && m.endTime &&
        timesOverlap(m.startTime, m.endTime, slot.startTime, slot.endTime));
    // Vérification CIBLÉE : ne pas bloquer un déplacement à cause d'un autre
    // conflit historique sans lien avec le match modifié.
    const matchSlotConflict = (candidate, scheduled = matches, slots = reservedSlots) => {
        if (!candidate || !candidate.startTime || !candidate.endTime)
            return true;
        if (slots.some(slot => timesOverlap(candidate.startTime, candidate.endTime, slot.startTime, slot.endTime)) ||
            externalReservations.some(slot => timesOverlap(candidate.startTime, candidate.endTime, slot.startTime, slot.endTime)))
            return true;
        const sameTeam = other => [candidate.team1Id, candidate.team2Id].some(id => id && (other.team1Id === id || other.team2Id === id));
        const localConflict = scheduled.some(other => other.id !== candidate.id && other.startTime && other.endTime &&
            timesOverlap(candidate.startTime, candidate.endTime, other.startTime, other.endTime) &&
            (candidate.exclusive || other.exclusive || candidate.fieldId === other.fieldId || sameTeam(other)));
        const foreignConflict = externalMatches.some(other => other.startTime && other.endTime &&
            timesOverlap(candidate.startTime, candidate.endTime, other.startTime, other.endTime) &&
            (candidate.exclusive || other.exclusive || candidate.fieldId === other.fieldId));
        const rotationConflict = [...scheduled.filter(m => m.id !== candidate.id), ...externalMatches]
            .some(other => other.startTime && other.endTime && candidate.fieldId && candidate.fieldId === other.fieldId &&
                rotationOverlap(timeToMinutes(candidate.startTime), timeToMinutes(candidate.endTime), matchPause,
                    timeToMinutes(other.startTime), timeToMinutes(other.endTime), pauseAfterMatch(other)));
        return localConflict || foreignConflict || rotationConflict;
    };
    const changedMatchConflict = (scheduled, ids, slots = reservedSlots) => ids.some(id => matchSlotConflict(scheduled.find(m => m.id === id), scheduled, slots));
    const hasExclusiveConflict = (scheduled, slots = reservedSlots) => {
        if (scheduled.some(m => isInsideReservedSlot(m, slots)))
            return true;
        if (foreignScheduleConflict(scheduled))
            return true;
        return scheduled.some(m => m.exclusive && m.startTime && m.endTime &&
            scheduled.some(other => other.id !== m.id && other.startTime && other.endTime &&
                timesOverlap(m.startTime, m.endTime, other.startTime, other.endTime)));
    };
    const saveEmptyReservedSlot = () => {
        if (!requireHub())
            return;
        const start = /^\d{2}:\d{2}$/.test(reservedStart) ? timeToMinutes(reservedStart) : -1;
        const duration = Number(reservedDuration);
        const field = fields.find(f => f.id === reservedFieldId) || fields[0];
        if (!field || start < 0 || start >= 1440 || !Number.isInteger(duration) || duration < 5 || start + duration > 1440) {
            showToast('Choisis un horaire, un terrain et une durée valides.', 'error');
            return;
        }
        const endTime = minutesToTime(start + duration);
        const startTime = minutesToTime(start);
        if (matches.some(m => m.startTime && m.endTime && timesOverlap(startTime, endTime, m.startTime, m.endTime)) ||
            reservedSlots.some(b => timesOverlap(startTime, endTime, b.startTime, b.endTime)) ||
            externalMatches.some(m => m.startTime && m.endTime && timesOverlap(startTime, endTime, m.startTime, m.endTime)) ||
            externalReservations.some(b => timesOverlap(startTime, endTime, b.startTime, b.endTime))) {
            showToast('Un match ou un autre créneau occupe déjà cet horaire. Déplace-le avant de réserver.', 'error');
            return;
        }
        const newSlot = { id: 'reserve-' + Date.now(), title: reservedTitle.trim() || 'Créneau réservé',
            startTime, endTime, fieldId: field.id, fieldName: field.name };
        const newCfg = { ...config, reservedSlots: [...reservedSlots, newSlot] };
        setConfig(newCfg);
        broadcastUpdate(newCfg, fields, teams, matches);
        setShowReservedSlotEditor(false);
        showToast('Créneau exclusif créé : tous les terrains sont bloqués.');
    };
    const deleteReservedSlot = (id) => {
        if (!window.confirm('Libérer ce créneau sur tous les terrains ?'))
            return;
        const newCfg = { ...config, reservedSlots: reservedSlots.filter(s => s.id !== id) };
        setConfig(newCfg);
        broadcastUpdate(newCfg, fields, teams, matches);
    };
    const assignMatchToReservedSlot = (slotId) => {
        if (!requireHub())
            return;
        const slot = reservedSlots.find(s => s.id === slotId);
        const matchId = reservedAssignChoices[slotId];
        const match = matches.find(m => m.id === matchId);
        if (!slot || !match) {
            showToast('Choisis le match à programmer.', 'error');
            return;
        }
        if (match.status !== 'pending' && !window.confirm('Ce match a déjà commencé ou est terminé. Modifier son horaire ?'))
            return;
        const others = matches.filter(m => m.id !== match.id);
        if (others.some(m => m.startTime && m.endTime && timesOverlap(slot.startTime, slot.endTime, m.startTime, m.endTime))) {
            showToast('Des matchs occupent maintenant ce créneau. Libère cet horaire avant de continuer.', 'error');
            return;
        }
        const updated = matches.map(m => m.id === match.id ? { ...m,
            startTime: slot.startTime, endTime: slot.endTime,
            fieldId: slot.fieldId, fieldName: slot.fieldName, exclusive: true } : m);
        const newCfg = { ...config, reservedSlots: reservedSlots.filter(s => s.id !== slotId) };
        if (changedMatchConflict(updated, [match.id], newCfg.reservedSlots)) {
            showToast('Conflit avec un autre match ou créneau réservé.', 'error');
            return;
        }
        setMatches(updated);
        setConfig(newCfg);
        broadcastUpdate(newCfg, fields, teams, updated);
        showToast('Match placé seul sur tous les terrains !');
    };
    // Exclusivité expliquée dans la modale : si le créneau est occupé,
    // proposer de déplacer uniquement ce match vers un horaire entièrement libre.
    const findFreeExclusiveSlot = (match) => {
        if (!(match === null || match === void 0 ? void 0 : match.startTime) || !(match === null || match === void 0 ? void 0 : match.endTime))
            return null;
        const duration = timeToMinutes(match.endTime) - timeToMinutes(match.startTime);
        if (duration <= 0 || duration > 1440)
            return null;
        const initial = Math.ceil(timeToMinutes(match.startTime) / 5) * 5;
        for (let start = initial; start + duration <= 1439; start += 5) {
            const startTime = minutesToTime(start);
            const endTime = minutesToTime(start + duration);
            if (config.hasLunchBreak && config.lunchStart && config.lunchEnd &&
                timesOverlap(startTime, endTime, config.lunchStart, config.lunchEnd))
                continue;
            const busyMatch = [...matches.filter(other => other.id !== match.id), ...externalMatches]
                .some(other => other.startTime && other.endTime &&
                timesOverlap(startTime, endTime, other.startTime, other.endTime));
            const busyReservation = [...reservedSlots, ...externalReservations].some(slot => timesOverlap(startTime, endTime, slot.startTime, slot.endTime));
            if (!busyMatch && !busyReservation)
                return { startTime, endTime };
        }
        return null;
    };
    const toggleMatchExclusive = (id) => {
        if (!requireHub())
            return;
        const match = matches.find(m => m.id === id);
        if (!match)
            return;
        setExclusiveWarning('');
        setExclusiveSuggestion(null);
        // Décocher libère simplement l'exclusivité, sans déplacer le match.
        if (match.exclusive) {
            const updated = matches.map(m => m.id === id ? { ...m, exclusive: false } : m);
            setMatches(updated);
            broadcastUpdate(config, fields, teams, updated);
            showToast('Ce match peut de nouveau avoir des rencontres en parallèle.');
            return;
        }
        if (!match.startTime || !match.endTime) {
            setExclusiveWarning('Ce match n’a pas encore de créneau. Programme-le d’abord.');
            return;
        }
        const parallel = [...matches.filter(m => m.id !== id), ...externalMatches].filter(m => m.startTime && m.endTime &&
            timesOverlap(match.startTime, match.endTime, m.startTime, m.endTime));
        const blocks = [...reservedSlots, ...externalReservations].filter(slot => timesOverlap(match.startTime, match.endTime, slot.startTime, slot.endTime));
        if (parallel.length || blocks.length) {
            const suggestion = findFreeExclusiveSlot(match);
            setExclusiveWarning(`${parallel.length} autre(s) match(s) et ${blocks.length} réservation(s) occupent cet horaire. ` +
                'Ce créneau ne peut pas être exclusif tant qu’il est partagé.');
            setExclusiveSuggestion(suggestion);
            return;
        }
        const updated = matches.map(m => m.id === id ? { ...m, exclusive: true } : m);
        setMatches(updated);
        broadcastUpdate(config, fields, teams, updated);
        showToast('Match exclusif activé : aucun autre match en parallèle.');
    };
    const applySuggestedExclusiveSlot = () => {
        if (!requireHub())
            return;
        const match = matches.find(m => m.id === movingMatchId);
        if (!match || !exclusiveSuggestion)
            return;
        if (match.status !== 'pending' &&
            !window.confirm('Le match est déjà commencé ou terminé. Déplacer son horaire sans modifier le score ?'))
            return;
        // Réévaluer le planning courant : les autres catégories peuvent avoir été modifiées.
        const latest = findFreeExclusiveSlot(match);
        if (!latest) {
            setExclusiveSuggestion(null);
            setExclusiveWarning('Aucun créneau entièrement libre pour ce match. Vérifie les horaires des autres catégories.');
            return;
        }
        if (latest.startTime !== exclusiveSuggestion.startTime || latest.endTime !== exclusiveSuggestion.endTime) {
            setExclusiveSuggestion(latest);
            setExclusiveWarning(`Le planning a changé. Nouveau créneau libre : ${latest.startTime}–${latest.endTime}. Confirme avec le bouton ci-dessous.`);
            return;
        }
        const updated = matches.map(m => m.id === match.id ? {
            ...m, startTime: latest.startTime, endTime: latest.endTime, exclusive: true
        } : m);
        // Contrôler ce match UNIQUEMENT (pas les anciens conflits du calendrier).
        if (changedMatchConflict(updated, [match.id])) {
            const newSuggestion = findFreeExclusiveSlot(match);
            setExclusiveSuggestion(newSuggestion);
            setExclusiveWarning(newSuggestion
                ? `Le créneau précédent est indisponible. Essaie ${newSuggestion.startTime}–${newSuggestion.endTime}.`
                : 'Aucun créneau entièrement libre pour le moment.');
            return;
        }
        setMatches(updated);
        broadcastUpdate(config, fields, teams, updated);
        setMoveStartTime(latest.startTime);
        setExclusiveSuggestion(null);
        setExclusiveWarning('');
        showToast(`Match déplacé à ${latest.startTime}, seul sur tous les terrains.`);
    };
    // Planification des matchs : les rencontres et leurs résultats ne sont jamais recréés.
    // L'ordre stable gère aussi plusieurs matchs à la même heure sur différents terrains.
    const sortedSchedule = () => [...matches].sort((a, b) => timeToMinutes(a.startTime) - timeToMinutes(b.startTime) ||
        String(a.fieldName || '').localeCompare(String(b.fieldName || '')) ||
        String(a.id).localeCompare(String(b.id)));
    const openMoveMatch = (matchId) => {
        var _a;
        const match = matches.find(m => m.id === matchId);
        if (!match)
            return;
        setMovingMatchId(matchId);
        setMoveMode('swap');
        setMoveTargetId('');
        setExclusiveWarning('');
        setExclusiveSuggestion(null);
        setMoveFieldId(match.fieldId || ((_a = fields[0]) === null || _a === void 0 ? void 0 : _a.id) || '');
        setMoveStartTime(match.startTime || config.startTime || '09:00');
    };
    const swapMatchSlots = (sourceId, targetId) => {
        if (!requireHub())
            return;
        const source = matches.find(m => m.id === sourceId);
        const target = matches.find(m => m.id === targetId);
        if (!source || !target || sourceId === targetId)
            return;
        if ((source.status !== 'pending' || target.status !== 'pending') &&
            !window.confirm('Un des matchs est commencé ou terminé. Modifier quand même son créneau sans changer son score ?'))
            return;
        const scheduleAttrs = ['startTime', 'endTime', 'fieldId', 'fieldName'];
        const updated = matches.map(m => {
            if (m.id !== sourceId && m.id !== targetId)
                return m;
            const other = m.id === sourceId ? target : source;
            const copy = { ...m };
            scheduleAttrs.forEach(k => { copy[k] = other[k]; });
            return copy;
        });
        if (changedMatchConflict(updated, [sourceId, targetId])) {
            showToast('Déplacement impossible : conflit de terrain, d’équipe ou de créneau réservé.', 'error');
            return;
        }
        // Bloque les rencontres simultanées d'une même équipe.
        if (hasTeamTimeConflict(updated, [sourceId, targetId])) {
            showToast('Déplacement impossible : une équipe jouerait deux matchs en même temps.', 'error');
            return;
        }
        setMatches(updated);
        broadcastUpdate(config, fields, teams, updated);
        setMovingMatchId(null);
        showToast('Créneaux échangés sans modifier les résultats !');
    };
    const hasTeamTimeConflict = (scheduled, changedIds) => {
        for (let i = 0; i < scheduled.length; i++) {
            const a = scheduled[i];
            if (!a.startTime || !a.endTime)
                continue;
            for (let j = i + 1; j < scheduled.length; j++) {
                const b = scheduled[j];
                if (!changedIds.includes(a.id) && !changedIds.includes(b.id))
                    continue;
                if (!b.startTime || !b.endTime)
                    continue;
                const sameTeam = [a.team1Id, a.team2Id].some(id => id && [b.team1Id, b.team2Id].includes(id));
                if (sameTeam && timeToMinutes(a.startTime) < timeToMinutes(b.endTime) &&
                    timeToMinutes(b.startTime) < timeToMinutes(a.endTime))
                    return true;
            }
        }
        return false;
    };
    // Boutons ↑ ↓ conservés pour les changements rapides.
    const handleMoveMatchOrder = (matchId, direction) => {
        const ordered = sortedSchedule();
        const index = ordered.findIndex(m => m.id === matchId);
        if (index < 0)
            return;
        const other = ordered[index + (direction === 'up' ? -1 : 1)];
        if (!other)
            return;
        swapMatchSlots(matchId, other.id);
    };
    const applyManualMatchSlot = () => {
        if (!requireHub())
            return;
        const match = matches.find(m => m.id === movingMatchId);
        const field = fields.find(f => f.id === moveFieldId);
        if (!match || !field || !/^\d{2}:\d{2}$/.test(moveStartTime)) {
            showToast('Sélectionne un terrain et une heure valides.', 'error');
            return;
        }
        const start = timeToMinutes(moveStartTime);
        const originalDuration = match.startTime && match.endTime
            ? timeToMinutes(match.endTime) - timeToMinutes(match.startTime) : 0;
        const duration = originalDuration > 0 ? originalDuration : (parseInt(config.duration, 10) || 15);
        if (start + duration >= 24 * 60) {
            showToast('Ce créneau dépasse la fin de la journée.', 'error');
            return;
        }
        const end = start + duration;
        const conflict = [...matches.filter(m => m.id !== match.id), ...externalMatches]
            .find(m => m.fieldId === field.id &&
            m.startTime && m.endTime && start < timeToMinutes(m.endTime) &&
            timeToMinutes(m.startTime) < end);
        if (conflict) {
            showToast('Ce terrain est occupé à cet horaire. Utilise Échanger pour prendre son créneau.', 'error');
            return;
        }
        if (match.status !== 'pending' && !window.confirm('Ce match a déjà commencé ou s’est terminé. Modifier son horaire ?'))
            return;
        const updated = matches.map(m => m.id === match.id ? {
            ...m, startTime: moveStartTime, endTime: minutesToTime(end),
            fieldId: field.id, fieldName: field.name
        } : m);
        if (changedMatchConflict(updated, [match.id])) {
            showToast('Créneau indisponible : match, rotation insuffisante, équipe ou réservation.', 'error');
            return;
        }
        if (hasTeamTimeConflict(updated, [match.id])) {
            showToast('Une des deux équipes joue déjà pendant ce créneau.', 'error');
            return;
        }
        setMatches(updated);
        broadcastUpdate(config, fields, teams, updated);
        setMovingMatchId(null);
        showToast('Horaire et terrain enregistrés !');
    };
    // Renommer une équipe
    const handleRenameTeam = () => {
        if (!editingTeamNameModal || !editTeamNameInput.trim())
            return;
        const updatedTeams = teams.map(t => t.id === editingTeamNameModal.id ? { ...t, name: editTeamNameInput.trim() } : t);
        setTeams(updatedTeams);
        setEditingTeamNameModal(null);
        setEditTeamNameInput('');
        broadcastUpdate(config, fields, updatedTeams, matches);
        showToast("Nom de l'équipe mis à jour !");
    };
    // Déplacer une équipe dans une autre poule sans créer de doublon
    const handleSwapTeamPool = (sourceTeamId, targetGroup) => {
        if (!targetGroup)
            return;
        // Trouver une équipe de la poule cible pour échanger les places proprement
        const numGroups = parseInt(config.numberOfGroups, 10) || 2;
        const groupNames = ['Poule A', 'Poule B', 'Poule C', 'Poule D'].slice(0, numGroups);
        // Repérer la poule actuelle de l'équipe
        const currentMatch = matches.find(m => m.group && m.group.startsWith('Poule') && (m.team1Id === sourceTeamId || m.team2Id === sourceTeamId));
        const currentGroup = currentMatch ? currentMatch.group : null;
        if (!currentGroup || currentGroup === targetGroup)
            return;
        // Chercher une équipe de la poule cible
        const targetTeamMatch = matches.find(m => m.group === targetGroup && (m.team1Id !== sourceTeamId && m.team2Id !== sourceTeamId));
        const targetTeamId = targetTeamMatch ? (targetTeamMatch.team1Id || targetTeamMatch.team2Id) : null;
        if (targetTeamId) {
            // Échanger les 2 équipes dans tous les matchs de poules existants
            const updatedMatches = matches.map(m => {
                if (!m.group || !m.group.startsWith('Poule'))
                    return m;
                let t1 = m.team1Id;
                let t2 = m.team2Id;
                if (t1 === sourceTeamId)
                    t1 = targetTeamId;
                else if (t1 === targetTeamId)
                    t1 = sourceTeamId;
                if (t2 === sourceTeamId)
                    t2 = targetTeamId;
                else if (t2 === targetTeamId)
                    t2 = sourceTeamId;
                return {
                    ...m,
                    team1Id: t1,
                    team2Id: t2
                };
            });
            setMatches(updatedMatches);
            broadcastUpdate(config, fields, teams, updatedMatches);
            showToast(`Permutation effectuée entre ${getTeam(sourceTeamId).name} et ${getTeam(targetTeamId).name} !`);
        }
        else {
            showToast("Impossible de permuter : aucune équipe trouvée dans la poule cible", "error");
        }
    };
    // Réorganisation sportive : poules, tours de qualification, matchs de
    // classement sur plusieurs terrains, petite finale seule puis finale seule.
    // Les créneaux exclusifs bloquent aussi les AUTRES catégories le même jour.
    const organizeFinalDay = (groupFixtures, phaseFixtures, preserveGroups = false) => {
        const duration = Math.max(5, Number(config.duration) || 15);
        const pause = matchPause;
        const firstMinute = timeToMinutes(config.startTime || '09:00');
        const reservations = [...reservedSlots, ...externalReservations];
        const occupied = [...externalMatches, ...(preserveGroups ? groupFixtures : [])];
        const planned = [];
        const fieldNext = new Map(fields.map(f => [f.id, firstMinute]));
        const fieldLoads = new Map(fields.map(f => [f.id, (preserveGroups ? groupFixtures : []).filter(m => m.fieldId === f.id).length]));
        const stageEnd = arr => Math.max(firstMinute, ...arr.filter(m => m.endTime).map(m => timeToMinutes(m.endTime)));
        const participantKeys = m => {
            const keys = [m.team1Id, m.team2Id].filter(Boolean).map(id => 'team:' + id);
            [m.source1, m.source2].forEach(source => {
                if ((source === null || source === void 0 ? void 0 : source.kind) === 'rank')
                    keys.push('rank:' + source.group + ':' + source.position);
            });
            return keys;
        };
        const conflicts = (fixture, start, end, fieldId, exclusive) => {
            const a = minutesToTime(start), b = minutesToTime(end);
            const reserved = reservations.find(slot => slot.startTime && slot.endTime &&
                timesOverlap(a, b, slot.startTime, slot.endTime));
            if (reserved)
                return timeToMinutes(reserved.endTime);
            const keys = participantKeys(fixture);
            const hit = occupied.find(other => {
                if (!other.startTime || !other.endTime)
                    return false;
                const overlaps = timesOverlap(a, b, other.startTime, other.endTime);
                const sameField = other.fieldId === fieldId;
                const tooSoon = sameField && rotationOverlap(start, end, pause,
                    timeToMinutes(other.startTime), timeToMinutes(other.endTime), pauseAfterMatch(other));
                return tooSoon || (overlaps && (exclusive || other.exclusive || sameField ||
                    (!other._eventId && keys.some(key => participantKeys(other).includes(key)))));
            });
            return hit ? timeToMinutes(hit.endTime) +
                (hit.fieldId === fieldId ? pauseAfterMatch(hit) : 0) : null;
        };
        const put = (fixture, earliest = firstMinute, exclusive = false) => {
            // Préserver une réservation manuelle déjà existante lors de la réorganisation.
            const mustBeExclusive = exclusive || !!fixture.exclusive;
            const compatibleFields = mustBeExclusive
                ? [fields.find(f => f.id === fixture.fieldId) || fields[0]].filter(Boolean)
                : fields;
            let best = null;
            for (const f of compatibleFields) {
                let start = Math.max(earliest, fieldNext.get(f.id) || firstMinute, firstMinute);
                for (let tries = 0; tries < 1800 && start + duration <= 1440; tries++) {
                    if (config.hasLunchBreak && config.lunchStart && config.lunchEnd &&
                        timesOverlap(minutesToTime(start), minutesToTime(start + duration), config.lunchStart, config.lunchEnd)) {
                        start = Math.max(start + 1, timeToMinutes(config.lunchEnd));
                        continue;
                    }
                    const until = conflicts(fixture, start, start + duration, f.id, mustBeExclusive);
                    if (until === null)
                        break;
                    start = Math.max(start + 1, until);
                }
                if (start + duration > 1440 || conflicts(fixture, start, start + duration, f.id, mustBeExclusive) !== null)
                    continue;
                if (!best || start < best.start ||
                    (start === best.start && (fieldLoads.get(f.id) || 0) < (fieldLoads.get(best.field.id) || 0)))
                    best = { field: f, start };
            }
            if (!best)
                return null;
            const item = { ...fixture, fieldId: best.field.id, fieldName: best.field.name,
                startTime: minutesToTime(best.start), endTime: minutesToTime(best.start + duration),
                exclusive: mustBeExclusive };
            fieldNext.set(best.field.id, best.start + duration + pause);
            fieldLoads.set(best.field.id, (fieldLoads.get(best.field.id) || 0) + 1);
            occupied.push(item);
            planned.push(item);
            return item;
        };
        if (!preserveGroups)
            for (const match of groupFixtures) {
                if (!put(match))
                    return { error: 'Pas assez de créneaux disponibles pour les matchs de poules.' };
            }
        let frontier = stageEnd(preserveGroups ? groupFixtures : planned) + (groupFixtures.length ? pause : 0);
        const final = phaseFixtures.find(m => m.id === 'ko-final' || m.stage === 'Grande Finale');
        const bronze = phaseFixtures.find(m => m.id === 'ko-bronze' || /3(?:ème|e)\s*\/\s*4/.test(m.stage || ''));
        const rankings = phaseFixtures.filter(m => ['Tournoi Classement', 'Tournoi Consolante'].includes(m.group));
        const preliminary = phaseFixtures.filter(m => m !== final && m !== bronze && !rankings.includes(m));
        const phaseById = new Map(phaseFixtures.map(m => [m.id, m]));
        const depthCache = new Map();
        const depth = (match, visited = new Set()) => {
            if (depthCache.has(match.id))
                return depthCache.get(match.id);
            if (visited.has(match.id))
                return 0;
            const nextVisited = new Set([...visited, match.id]);
            const sources = [match.source1, match.source2].filter(Boolean);
            const deps = sources.filter(x => ['winner', 'loser'].includes(x.kind)).map(x => phaseById.get(x.matchId)).filter(Boolean);
            let result = deps.length ? 1 + Math.max(...deps.map(m => depth(m, nextVisited))) : 0;
            // Prise en charge des anciens calendriers sans liens de qualification.
            if (!sources.length)
                result = /Demi-Finale/.test(match.stage || '') ? 2 : /Quart/.test(match.stage || '') ? 1 : 0;
            depthCache.set(match.id, result);
            return result;
        };
        const levels = [...new Set(preliminary.map(m => depth(m)))].sort((a, b) => a - b);
        for (const level of levels) {
            const wave = preliminary.filter(m => depth(m) === level);
            const batch = [];
            for (const m of wave) {
                const placed = put(m, frontier, false);
                if (!placed)
                    return { error: 'Pas assez de place pour les tours de qualification avant les finales.' };
                batch.push(placed);
            }
            frontier = stageEnd(batch) + pause;
        }
        // Les places chiffrées suivent l’ordre décroissant avant la petite finale.
        if (rankings.length) {
            const wave = [];
            let nextPlacement = frontier;
            for (const m of rankings.slice().sort((a, b) => csvPlacementStart(b) - csvPlacementStart(a))) {
                const numbered = csvPlacementStart(m) > 0;
                const placed = put(m, numbered ? nextPlacement : frontier, false);
                if (!placed)
                    return { error: 'Pas assez de créneaux pour les matchs de classement.' };
                wave.push(placed);
                if (numbered)
                    nextPlacement = timeToMinutes(placed.endTime) + pause;
            }
            frontier = stageEnd(wave) + pause;
        }
        if (bronze) {
            const placed = put(bronze, frontier, true);
            if (!placed)
                return { error: 'Impossible de réserver la petite finale seule sur tous les terrains.' };
            frontier = timeToMinutes(placed.endTime) + pause;
        }
        if (final) {
            const placed = put(final, frontier, true);
            if (!placed)
                return { error: 'Impossible de réserver la grande finale seule en dernier match.' };
        }
        return { matches: preserveGroups ? [...groupFixtures, ...planned] : planned };
    };
    // Corrige un calendrier déjà enregistré sans supprimer les matchs de poules,
    // ni leurs scores. Les matchs de phases finales doivent être encore non joués.
    const reorderFinalMatches = () => {
        if (!requireHub())
            return;
        const isFinalPhase = m => ['Phase Finale Principale', 'Phase Finale', 'Tournoi Classement', 'Tournoi Consolante'].includes(m.group);
        const groupMatches = matches.filter(m => !isFinalPhase(m));
        const phaseMatches = matches.filter(isFinalPhase);
        if (!phaseMatches.some(m => m.id === 'ko-final' || m.stage === 'Grande Finale')) {
            showToast('Pas de finale dans ce calendrier. Génère d’abord les phases finales.', 'error');
            return;
        }
        if (phaseMatches.some(m => m.status !== 'pending' || csvMatchHasProtectedData(m))) {
            showToast('Des matchs de phase finale ont déjà commencé : leurs horaires sont conservés. Réorganisation automatique désactivée.', 'error');
            return;
        }
        if (groupMatches.some(m => !m.startTime || !m.endTime)) {
            showToast('Il manque des horaires de poules : impossible de réorganiser sans les modifier.', 'error');
            return;
        }
        const next = organizeFinalDay(groupMatches, phaseMatches, true);
        if (next.error) {
            showToast(next.error, 'error');
            return;
        }
        setMatches(next.matches);
        broadcastUpdate(config, fields, teams, next.matches);
        showToast('Classements en premier, petite finale seule, grande finale seule et en dernier. Aucun score effacé.');
    };
    // Calendrier multi-poules et élimination directe, sans perte involontaire de résultats.
    const generateSchedule = (overrideTeams = null, automatic = false) => {
        const sourceTeams = Array.isArray(overrideTeams) ? overrideTeams : teams;
        if (!requireHub())
            return;
        if (sourceTeams.length < 2 || fields.length === 0) {
            showToast('Il faut au moins 2 équipes et un terrain.', 'error');
            return;
        }
        // Interdit d'écraser des scores, événements ou MVP, même après confirmation.
        if (matches.some(csvMatchHasProtectedData)) {
            showToast('Calendrier protégé : des résultats ou événements sont saisis. Corrige les rencontres individuellement.', 'error');
            return;
        }
        // Sans score, une régénération manuelle peut quand même déplacer des créneaux.
        if (!automatic && matches.length && !window.confirm(
            'Remplacer les rencontres non jouées et leurs créneaux ? Les équipes et réservations seront conservées, mais les changements manuels du calendrier pourront être perdus.'
        )) return;
        let rawMatches = [];
        let nextTeams = sourceTeams;
        if (config.format === 'knockout')
            rawMatches = generateKnockoutTree(sourceTeams);
        else {
            const names = config.format === 'round_robin' ? ['Poule Unique'] : activeGroupNames;
            let sizes;
            if (config.format === 'round_robin')
                sizes = [sourceTeams.length];
            else {
                const autoSizes = configuredPoolSizes(sourceTeams.length, config);
                if (!autoSizes) {
                    showToast(config.poolMode === 'two_large' ? 'Pour 2 grandes poules, inscrivez un nombre PAIR de 12 à 32 équipes.' : 'Pour les poules de 4 ou 5, choisissez un nombre PAIR de 8 à 32 équipes.', 'error');
                    return;
                }
                if (names.length !== autoSizes.length) {
                    showToast(`Pour ${sourceTeams.length} équipes : ${autoSizes.length} poules obligatoires. Activez la répartition automatique.`, 'error');
                    return;
                }
                sizes = autoSizes;
            }
            const targetGroups = names.map((name, i) => ({ name, size: sizes[i], members: [] }));
            // À la première génération seulement, répartir les équipes sans poule attribuée.
            // Après la moindre affectation manuelle, ne modifier aucune poule en silence.
            const pristine = sourceTeams.every(t => !t.group);
            if (pristine) {
                sourceTeams.forEach((t, i) => {
                    const target = targetGroups.find(g => g.members.length < g.size);
                    if (target)
                        target.members.push(t);
                });
            }
            const allAssignmentsValid = pristine || (sourceTeams.every(t => names.includes(t.group)) &&
                names.every((g, i) => sourceTeams.filter(t => t.group === g).length === sizes[i]));
            if (!allAssignmentsValid) {
                const summary = targetGroups.map(g => `${g.name}: ${sourceTeams.filter(t => t.group === g.name).length}/${g.size}`).join(' · ');
                showToast(`Affectations non équilibrées : ${summary}. Déplacez les équipes puis recommencez.`, 'error');
                return;
            }
            // Les poules explicitement choisies sont la seule source pour le calendrier.
            if (!pristine)
                targetGroups.forEach(g => { g.members = sourceTeams.filter(t => t.group === g.name); });
            const mapGroup = new Map(targetGroups.flatMap(g => g.members.map(t => [t.id, g.name])));
            nextTeams = sourceTeams.map(t => ({ ...t, group: mapGroup.get(t.id) }));
            const perPool = targetGroups.map(g => generateRoundRobin(g.members, g.name));
            const maxMatches = Math.max(...perPool.map(a => a.length), 0);
            for (let i = 0; i < maxMatches; i++)
                perPool.forEach(a => { if (a[i])
                    rawMatches.push(a[i]); });
            if (config.format !== 'round_robin') {
                rawMatches.push(...createTournamentPhases(names, sizes, config.hasPlayoffs !== false, config.hasConsolation !== false, config.twoPoolFinalMode || 'cross'));
            }
        }
        const groupFixtures = rawMatches.filter(m => !['Phase Finale Principale', 'Phase Finale', 'Tournoi Classement', 'Tournoi Consolante'].includes(m.group));
        const phaseFixtures = rawMatches.filter(m => ['Phase Finale Principale', 'Phase Finale', 'Tournoi Classement', 'Tournoi Consolante'].includes(m.group));
        const prepared = organizeFinalDay(groupFixtures, phaseFixtures);
        if (prepared.error) {
            showToast(prepared.error, 'error');
            return;
        }
        const scheduled = prepared.matches;
        setTeams(nextTeams);
        setMatches(scheduled);
        broadcastUpdate(config, fields, nextTeams, scheduled);
        showToast(`Calendrier : ${scheduled.length} matchs, ${config.format === 'knockout' ? 0 : config.format === 'round_robin' ? 1 : activeGroupNames.length} poules.`);
        chooseOrganizerTab('matches');
    };
    const generateRoundRobin = (teamList, groupName) => {
        let t = [...teamList];
        if (t.length % 2 !== 0)
            t.push({ id: 'bye', name: 'Exempt', isBye: true });
        const n = t.length;
        const rounds = n - 1;
        const matchesPerRound = n / 2;
        const result = [];
        for (let round = 0; round < rounds; round++) {
            for (let m = 0; m < matchesPerRound; m++) {
                const home = (round + m) % (n - 1);
                let away = (n - 1 - m + round) % (n - 1);
                if (m === 0)
                    away = n - 1;
                const t1 = t[home];
                const t2 = t[away];
                if (!t1.isBye && !t2.isBye) {
                    result.push({
                        id: `m-${groupName}-${round + 1}-${t1.id}-${t2.id}`,
                        group: groupName,
                        stage: `Journée ${round + 1}`,
                        team1Id: t1.id,
                        team2Id: t2.id,
                        score1: null,
                        score2: null,
                        pens1: null,
                        pens2: null,
                        status: 'pending',
                        events: []
                    });
                }
            }
        }
        return result;
    };
    const generateKnockoutTree = (teamList) => {
        var _a, _b;
        const matches = [];
        const n = teamList.length;
        for (let i = 0; i < Math.floor(n / 2); i++) {
            matches.push({
                id: `ko-qf-${i}`,
                stage: n > 4 ? `Quart de Finale ${i + 1}` : `Demi-Finale ${i + 1}`,
                group: 'Phase Finale',
                team1Id: ((_a = teamList[i * 2]) === null || _a === void 0 ? void 0 : _a.id) || null,
                team2Id: ((_b = teamList[i * 2 + 1]) === null || _b === void 0 ? void 0 : _b.id) || null,
                score1: null,
                score2: null,
                status: 'pending',
                events: []
            });
        }
        return matches;
    };
    // Répartit les rencontres non commencées sur les terrains disponibles.
    // Les résultats, les finales, les réservations et les rencontres en cours sont fixes.
    const buildBalancedFieldPlan = availableFields => {
        var _a;
        if (!availableFields.length)
            return { error: 'Aucun terrain disponible.' };
        const phaseGroups = new Set(['Phase Finale Principale', 'Phase Finale', 'Tournoi Classement', 'Tournoi Consolante']);
        const movable = matches.filter(m => m.status === 'pending' && !csvMatchHasProtectedData(m) && !m.exclusive && !phaseGroups.has(m.group));
        if (!movable.length)
            return { error: 'Aucun match de poule non commencé à rééquilibrer.' };
        const movableIds = new Set(movable.map(m => m.id));
        const fixed = matches.filter(m => !movableIds.has(m.id));
        const occupied = [...fixed, ...externalMatches];
        const busySlots = [...reservedSlots, ...externalReservations];
        const startMinute = timeToMinutes(config.startTime || '09:00');
        const phaseStart = Math.min(1440, ...fixed.filter(m => phaseGroups.has(m.group) && m.startTime)
            .map(m => timeToMinutes(m.startTime)));
        const pause = matchPause;
        const phaseLimit = phaseStart < 1440 ? phaseStart - pause : 1440;
        const counts = new Map(availableFields.map(f => [f.id, fixed.filter(m => m.fieldId === f.id).length]));
        const nextByField = new Map(availableFields.map(f => [f.id, startMinute]));
        const staged = [];
        const sorted = [...movable].sort((a, b) => timeToMinutes(a.startTime) - timeToMinutes(b.startTime) || String(a.id).localeCompare(String(b.id)));
        for (const match of sorted) {
            const duration = timeToMinutes(match.endTime) - timeToMinutes(match.startTime);
            if (!Number.isFinite(duration) || duration <= 0 || duration > 180)
                return { error: 'Un match possède une durée invalide : ' + (match.stage || match.id) };
            let chosen = null;
            for (const field of availableFields) {
                let t = Math.max(startMinute, nextByField.get(field.id) || startMinute);
                let attempts = 0;
                while (t + duration <= phaseLimit && t + duration < 1440 && attempts++ < 600) {
                    const startTime = minutesToTime(t), endTime = minutesToTime(t + duration);
                    if (config.hasLunchBreak && config.lunchStart && config.lunchEnd &&
                        timesOverlap(startTime, endTime, config.lunchStart, config.lunchEnd)) {
                        t = Math.max(t + 1, timeToMinutes(config.lunchEnd));
                        continue;
                    }
                    const reservation = busySlots.find(slot => timesOverlap(startTime, endTime, slot.startTime, slot.endTime));
                    if (reservation) {
                        t = Math.max(t + 1, timeToMinutes(reservation.endTime));
                        continue;
                    }
                    const conflict = occupied.find(other => {
                        if (!other.startTime || !other.endTime)
                            return false;
                        const overlaps = timesOverlap(startTime, endTime, other.startTime, other.endTime);
                        const tooSoon = other.fieldId === field.id && rotationOverlap(t, t + duration, pause,
                            timeToMinutes(other.startTime), timeToMinutes(other.endTime), pauseAfterMatch(other));
                        return tooSoon || (overlaps && (other.exclusive || other.fieldId === field.id ||
                            (!other._eventId && [match.team1Id, match.team2Id].some(id => id && (id === other.team1Id || id === other.team2Id)))));
                    });
                    if (conflict) {
                        const rotation = conflict.fieldId === field.id ? pauseAfterMatch(conflict) : 0;
                        t = Math.max(t + 1, timeToMinutes(conflict.endTime) + rotation);
                        continue;
                    }
                    // Favoriser la répartition, sans décaler exagérément les horaires.
                    const score = t + (counts.get(field.id) || 0) * Math.min(8, Math.max(3, duration / 3));
                    if (!chosen || score < chosen.score || (score === chosen.score && t < chosen.t))
                        chosen = { field, t, score };
                    break;
                }
            }
            if (!chosen)
                return { error: 'Impossible de répartir les matchs avant les phases finales sans conflit.' };
            const placed = { ...match, fieldId: chosen.field.id, fieldName: chosen.field.name,
                startTime: minutesToTime(chosen.t), endTime: minutesToTime(chosen.t + duration) };
            staged.push(placed);
            occupied.push(placed);
            counts.set(chosen.field.id, (counts.get(chosen.field.id) || 0) + 1);
            nextByField.set(chosen.field.id, chosen.t + duration + pause);
        }
        const byId = new Map(staged.map(m => [m.id, m]));
        return { matches: matches.map(m => byId.get(m.id) || m), count: staged.length };
    };
    const rebalanceFieldSchedule = () => {
        if (!requireHub())
            return;
        const result = buildBalancedFieldPlan(fields);
        if (result.error) {
            showToast(result.error, 'error');
            return;
        }
        if (!window.confirm(`Rééquilibrer ${result.count} matchs non commencés sur ${fields.length} terrains ? Les finales, réservations et résultats seront conservés.`))
            return;
        setMatches(result.matches);
        broadcastUpdate(config, fields, teams, result.matches);
        showToast(`${result.count} rencontres réparties entre ${fields.length} terrains.`);
    };
    // Gestion des Terrains
    const handleAddField = () => {
        const name = newFieldName.trim();
        if (!name)
            return;
        if (fields.some(f => f.name.toLocaleLowerCase('fr') === name.toLocaleLowerCase('fr'))) {
            showToast('Ce terrain existe déjà.', 'error');
            return;
        }
        const newFields = [...fields, { id: `f-${Date.now()}`, name }];
        // Tant qu'aucun match n'a commencé, rééquilibrer automatiquement.
        // En cours de tournoi, ne jamais modifier des horaires sans confirmation.
        const canAuto = hubReady && matches.length > 0 && matches.every(m => m.status === 'pending' && !csvMatchHasProtectedData(m));
        const result = canAuto ? buildBalancedFieldPlan(newFields) : null;
        setFields(newFields);
        setNewFieldName('');
        if (result && !result.error) {
            setMatches(result.matches);
            broadcastUpdate(config, newFields, teams, result.matches);
            showToast(`Terrain ajouté : ${result.count} matchs de poule répartis sur ${newFields.length} terrains.`);
        }
        else {
            broadcastUpdate(config, newFields, teams, matches);
            showToast((result === null || result === void 0 ? void 0 : result.error) ? `Terrain ajouté. ${result.error}` :
                'Terrain ajouté. Utilise « Équilibrer » pour réorganiser les matchs non commencés.');
        }
    };
    const handleRemoveField = (id) => {
        if (fields.length <= 1) {
            showToast('Conservez au moins un terrain !', 'error');
            return;
        }
        if ([...matches, ...externalMatches].some(m => m.fieldId === id) ||
            [...reservedSlots, ...externalReservations].some(s => s.fieldId === id)) {
            showToast('Ce terrain est utilisé. Déplace les matchs et les réservations avant de le supprimer.', 'error');
            return;
        }
        const updated = fields.filter(f => f.id !== id);
        setFields(updated);
        broadcastUpdate(config, updated, teams, matches);
    };
    // Gestion des Équipes
    const handleAddTeam = () => {
        if (!newTeamName.trim())
            return;
        const newTeam = {
            id: `t-${Date.now()}`,
            name: newTeamName.trim(),
            color: selectedColor,
            players: []
        };
        const updated = [...teams, newTeam];
        setTeams(updated);
        setNewTeamName('');
        broadcastUpdate(config, fields, updated, matches);
        showToast(`Équipe "${newTeam.name}" inscrite !`);
    };
    const csvUpdateTeamLogo = (teamId, value) => {
        if (userRole !== 'editor' || !csvHasOwnerSession() || !requireHub()) return;
        const logoUrl = csvSafeLogoUrl(value);
        if (value && !logoUrl) {
            showToast('Logo refusé : utilise une URL HTTPS ou une image PNG/JPEG/WebP légère.', 'error');
            return;
        }
        if (!dbRef.current || cloudStatus !== 'online') {
            showToast('Connexion Firebase nécessaire pour enregistrer le logo.', 'error'); return;
        }
        // Écriture atomique : ne pas écraser les autres modifications d'équipes
        // effectuées simultanément par un autre organisateur.
        const docRef = dbRef.current.collection('tournaments').doc(tournamentDocId(tournament.id));
        return dbRef.current.runTransaction(async transaction => {
            const snapshot = await transaction.get(docRef);
            if (!snapshot.exists || !Array.isArray(snapshot.data().teams))
                throw new Error('Les équipes ne sont pas encore synchronisées.');
            const currentTeams = snapshot.data().teams;
            if (!currentTeams.some(t => t.id === teamId))
                throw new Error('Cette équipe n’existe plus sur le serveur.');
            const updatedTeams = currentTeams.map(t => t.id === teamId ? { ...t, logoUrl } : t);
            transaction.update(docRef, { teams: updatedTeams, updatedAt: new Date().toISOString() });
            return updatedTeams;
        })
            .then(updated => { setTeams(updated); showToast(logoUrl ? 'Logo du club enregistré.' : 'Logo retiré.'); })
            .catch(err => showToast('Logo non enregistré : ' + err.message, 'error'));
    };
    const handleRemoveTeam = (id) => {
        if (!teams.some(t => t.id === id)) return;
        // Même un match sans score conserve une référence à cette équipe.
        // Sa suppression rendrait calendrier et classements incohérents.
        if (matches.some(m => csvMatchReferencesTeam(m, id))) {
            showToast('Suppression bloquée : cette équipe figure dans le calendrier. Réinitialise d’abord le calendrier si nécessaire.', 'error');
            return;
        }
        if (!window.confirm('Retirer cette équipe du tournoi ?')) return;
        const updated = teams.filter(t => t.id !== id);
        setTeams(updated);
        broadcastUpdate(config, fields, updated, matches);
        showToast('Équipe retirée');
    };
    const handleAddPlayerToTeam = (teamId, namesText) => {
        // Coller plusieurs noms, séparés par retours à la ligne, virgules ou points-virgules.
        const entered = String(namesText || '').split(/[\n,;]+/).map(name => name.trim()).filter(Boolean);
        if (!entered.length)
            return;
        const currentTeam = teams.find(t => t.id === teamId);
        if (!currentTeam)
            return;
        const existing = new Set((currentTeam.players || []).map(name => name.trim().toLocaleLowerCase('fr')));
        const additions = entered.filter(name => {
            const key = name.toLocaleLowerCase('fr');
            if (existing.has(key))
                return false;
            existing.add(key);
            return true;
        });
        if (!additions.length) {
            showToast('Ces joueurs sont déjà inscrits dans cette équipe.', 'error');
            return;
        }
        const updated = teams.map(t => t.id === teamId
            ? { ...t, players: [...(t.players || []), ...additions] }
            : t);
        setTeams(updated);
        setNewPlayerInputs(previous => ({ ...previous, [teamId]: '' }));
        broadcastUpdate(config, fields, updated, matches);
        showToast(`${additions.length} joueur(s) ajouté(s) à l'effectif`);
    };
    const handleRemovePlayerFromTeam = (teamId, idx) => {
        const updated = teams.map(t => {
            if (t.id === teamId) {
                const p = [...(t.players || [])];
                p.splice(idx, 1);
                return { ...t, players: p };
            }
            return t;
        });
        setTeams(updated);
        broadcastUpdate(config, fields, updated, matches);
    };
    // Classements cohérents avec la composition des poules et les qualifications.
    const calculateStandings = (groupFilter = null) => {
        if (groupFilter)
            return standingsFor(teams, matches, groupFilter, config);
        const names = config.format === 'round_robin' ? ['Poule Unique'] : activeGroupNames;
        return names.flatMap(g => standingsFor(teams, matches, g, config));
    };
    // Sauvegarde du match
    const saveMatchDetails = () => {
        if (navigator.onLine === false) {
            showToast('Hors connexion : saisie bloquée pour protéger les résultats.', 'error');
            return;
        }
        if (!editingMatch)
            return;
        // Si match à élimination directe et égalité : obliger la saisie des penalties
        const isKnockout = editingMatch.group && (editingMatch.group.includes('Finale') || editingMatch.group.includes('Consolante') || editingMatch.group.includes('Classement') || editingMatch.group.includes('Élimination'));
        if (isKnockout && editingMatch.score1 !== null && editingMatch.score1 === editingMatch.score2 && editingMatch.status === 'finished') {
            if (editingMatch.pens1 === null || editingMatch.pens2 === null || editingMatch.pens1 === editingMatch.pens2) {
                showToast('Match nul en phase finale : veuillez renseigner les Tirs au But pour désigner un vainqueur !', 'error');
                return;
            }
        }
        const originalMatch = matches.find(m => m.id === editingMatch.id);
        const selectedField = fields.find(f => f.id === editingMatch.fieldId);
        const savedMatch = selectedField ? { ...editingMatch, fieldName: selectedField.name } : editingMatch;
        const planningChanged = originalMatch && (savedMatch.fieldId !== originalMatch.fieldId ||
            savedMatch.startTime !== originalMatch.startTime || savedMatch.endTime !== originalMatch.endTime);
        if (planningChanged) {
            if (!requireHub()) return;
            if (matchSlotConflict(savedMatch, matches)) {
                showToast('Créneau ou terrain occupé : choisis un horaire et un terrain disponibles.', 'error');
                return;
            }
            if (originalMatch.status !== 'pending' &&
                !window.confirm('Ce match a déjà commencé ou s’est terminé. Modifier son horaire ou terrain sans effacer le résultat ?'))
                return;
        }
        let updated = matches.map(m => m.id === savedMatch.id ? savedMatch : m);
        const standingsFromMatches = groupName => standingsFor(teams, updated, groupName, config);
        const isGroupComplete = (groupName) => {
            const fixtures = updated.filter(m => m.group === groupName);
            return fixtures.length > 0 && fixtures.every(m => m.status === 'finished');
        };
        const winnerOf = (matchId) => {
            const m = updated.find(m => m.id === matchId);
            if (!m || m.status !== 'finished' || !m.team1Id || !m.team2Id)
                return null;
            if (Number(m.score1) > Number(m.score2))
                return m.team1Id;
            if (Number(m.score2) > Number(m.score1))
                return m.team2Id;
            if (m.pens1 != null && m.pens2 != null && Number(m.pens1) !== Number(m.pens2))
                return Number(m.pens1) > Number(m.pens2) ? m.team1Id : m.team2Id;
            return null;
        };
        const loserOf = (matchId) => {
            const m = updated.find(m => m.id === matchId), winner = winnerOf(matchId);
            if (!m || !winner)
                return null;
            return winner === m.team1Id ? m.team2Id : m.team1Id;
        };
        const resolveSource = (source) => {
            var _a;
            if (!source)
                return null;
            if (source.kind === 'winner')
                return winnerOf(source.matchId);
            if (source.kind === 'loser')
                return loserOf(source.matchId);
            if (source.kind === 'rank' && isGroupComplete(source.group))
                return ((_a = standingsFromMatches(source.group)[source.position]) === null || _a === void 0 ? void 0 : _a.team.id) || null;
            return null;
        };
        // Pour les nouveaux calendriers : résolution des quarts, demies et finales.
        // Pour les calendriers déjà enregistrés : compatibilité avec les anciens IDs.
        const groupNames = config.format === 'round_robin' ? ['Poule Unique'] : activeGroupNames;
        const n = groupNames.length;
        const legacySource = (m, side) => {
            const a = groupNames[0], b = groupNames[1];
            if (n === 1) {
                if (m.id === 'ko-semi-1')
                    return side === 1 ? { kind: 'rank', group: a, position: 0 } : { kind: 'rank', group: a, position: 3 };
                if (m.id === 'ko-semi-2')
                    return side === 1 ? { kind: 'rank', group: a, position: 1 } : { kind: 'rank', group: a, position: 2 };
            }
            if (n === 2) {
                const old = {
                    'ko-semi-1': [{ kind: 'rank', group: a, position: 0 }, { kind: 'rank', group: b, position: 1 }],
                    'ko-semi-2': [{ kind: 'rank', group: b, position: 0 }, { kind: 'rank', group: a, position: 1 }],
                    'cons-semi-1': [{ kind: 'rank', group: a, position: 2 }, { kind: 'rank', group: b, position: 3 }],
                    'cons-semi-2': [{ kind: 'rank', group: b, position: 2 }, { kind: 'rank', group: a, position: 3 }],
                    'cons-final': [{ kind: 'winner', matchId: 'cons-semi-1' }, { kind: 'winner', matchId: 'cons-semi-2' }],
                    'rank-7-8': [{ kind: 'loser', matchId: 'cons-semi-1' }, { kind: 'loser', matchId: 'cons-semi-2' }]
                };
                if (old[m.id])
                    return old[m.id][side - 1];
            }
            if (m.id === 'ko-final')
                return { kind: 'winner', matchId: side === 1 ? 'ko-semi-1' : 'ko-semi-2' };
            return null;
        };
        // Plusieurs passages permettent d'alimenter tous les tours jusqu'à la finale.
        for (let pass = 0; pass < 6; pass++) {
            const fixtures = updated.filter(m => ['Phase Finale Principale', 'Tournoi Consolante', 'Tournoi Classement'].includes(m.group));
            fixtures.forEach(f => {
                const a = resolveSource(f.source1 || legacySource(f, 1));
                const b = resolveSource(f.source2 || legacySource(f, 2));
                if (!f.source1 && !f.source2 && !legacySource(f, 1) && !legacySource(f, 2))
                    return;
                updated = updated.map(m => {
                    if (m.id !== f.id || m.status === 'finished')
                        return m;
                    return { ...m, team1Id: a || null, team2Id: b || null };
                });
            });
        }
        const auditEvent = csvMatchAudit(tournament.id, originalMatch, savedMatch, 'Feuille de match — Calendrier & Scores');
        setMatches(updated);
        broadcastUpdate(config, fields, teams, updated, auditEvent, true);
        setEditingMatch(null);
        showToast('Score et match enregistrés !');
    };
    // Statistiques des SCORES enregistrés (et non des événements « buteur »).
    // Les scores des matchs en direct ou saisis sans passer en « Terminé »
    // doivent aussi mettre les compteurs à jour.
    const computeGoalSummary = (matchList) => {
        const toScore = value => {
            if (value === null || value === undefined || String(value).trim() === '')
                return null;
            const n = Number(value);
            return Number.isInteger(n) && n >= 0 ? n : null;
        };
        return (Array.isArray(matchList) ? matchList : []).reduce((acc, m) => {
            if (!m || !m.team1Id || !m.team2Id || m.kind === 'reservation' || m.kind === 'réservation')
                return acc;
            const score1 = toScore(m.score1);
            const score2 = toScore(m.score2);
            // Ne jamais interpréter une case de score vide comme 0-0.
            if (score1 === null || score2 === null)
                return acc;
            acc.scoredMatches += 1;
            acc.totalGoals += score1 + score2;
            if (m.status === 'finished')
                acc.completedMatches += 1;
            return acc;
        }, { totalGoals: 0, scoredMatches: 0, completedMatches: 0 });
    };
    const stats = useMemo(() => {
        const scorers = {};
        const mvps = {};
        const goalSummary = computeGoalSummary(matches);
        let totalCards = 0;
        matches.forEach(m => {
            if (m.mvp) {
                // Conserver le nom de joueur existant, avec l'ID du club quand il est connu.
                let clubId = m.mvpTeamId && teams.some(t => t.id === m.mvpTeamId) ? m.mvpTeamId : null;
                if (!clubId) {
                    const participants = [m.team1Id, m.team2Id]
                        .map(id => teams.find(t => t.id === id))
                        .filter(Boolean);
                    const candidates = participants.filter(t => (t.players || []).some(p => p === m.mvp));
                    if (candidates.length === 1)
                        clubId = candidates[0].id;
                }
                const key = JSON.stringify([m.mvp, clubId]);
                if (!mvps[key])
                    mvps[key] = { player: m.mvp, teamId: clubId, count: 0 };
                mvps[key].count++;
            }
            (m.events || []).forEach(e => {
                if (e.type === 'goal') {
                    const key = JSON.stringify([e.player, e.teamId]);
                    scorers[key] = scorers[key] || { player: e.player, teamId: e.teamId, count: 0 };
                    scorers[key].count++;
                }
                if (e.type === 'yellow' || e.type === 'red')
                    totalCards++;
            });
        });
        return {
            topScorers: Object.values(scorers).sort((a, b) => b.count - a.count).slice(0, 5),
            topMvps: Object.values(mvps).sort((a, b) => b.count - a.count || a.player.localeCompare(b.player)),
            totalGoals: goalSummary.totalGoals,
            totalCards,
            completedMatches: goalSummary.completedMatches,
            scoredMatches: goalSummary.scoredMatches,
            averageGoals: goalSummary.scoredMatches > 0 ? goalSummary.totalGoals / goalSummary.scoredMatches : 0,
            totalMatches: matches.length
        };
    }, [matches, teams]);
    // Liens de partage complets
    const buildShareUrl = (role) => {
        // Dedicated entry points avoid re-opening a spectator-only installed shortcut
        // when a club organizer copies an organizer invitation (and vice versa).
        let base = OFFICIAL_PUBLIC_URL + (role === 'editor' ? 'organisateur.html' : 'spectateur.html');
        let query = `?role=${role}&tournament=${encodeURIComponent(tournament.id)}`;
        if (role === 'viewer')
            query += `&day=${encodeURIComponent(tournament.date)}`;
        try {
            const saved = localStorage.getItem('cslv_firebase_config');
            if (saved) {
                const parsed = JSON.parse(saved);
                if (parsed.apiKey && parsed.projectId) {
                    const mini = { k: parsed.apiKey, p: parsed.projectId };
                    query += `&cloud=${btoa(JSON.stringify(mini))}`;
                }
            }
        }
        catch (e) { }
        return `${base}${query}`;
    };
    // Affiche dédiée : navigation classique plutôt que popup, compatible iPhone Safari.
    const printQrPoster = () => {
        const target = buildShareUrl(selectedQrType);
        window.location.assign(`./affiche-qr.html?target=${encodeURIComponent(target)}&titre=${encodeURIComponent(config.name || 'Tournoi CS La Verpillière')}`);
    };
    const copyToClipboard = (text, type) => {
        try {
            const ta = document.createElement('textarea');
            ta.value = text;
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
            setCopiedLinkType(type);
            showToast('Lien copié dans le presse-papier !');
            setTimeout(() => setCopiedLinkType(null), 2500);
        }
        catch (e) {
            showToast('Erreur de copie', 'error');
        }
    };
    return (React.createElement("div", { className: spectatorSection ? "csv-v74-inline-view" : "min-h-screen text-slate-100 flex flex-col font-sans" + (userRole === 'editor' ? " csv-v74-organizer" : "") },
        notification && (React.createElement("div", { className: `fixed top-4 right-4 z-[10050] px-4 py-3 rounded-xl border text-xs sm:text-sm font-bold shadow-2xl transition animate-bounce ${notification.type === 'error' ? 'bg-rose-950 border-rose-600 text-rose-200' : 'bg-red-950 border-amber-500 text-amber-200'}` }, notification.message)),
        !spectatorSection && React.createElement("header", { className: "csv-v74-tournament-banner border-b border-red-950 bg-gradient-to-r from-[#200507] via-[#160507] to-[#1c0608] sticky top-0 z-40 shadow-xl" },
            React.createElement("div", { className: "max-w-7xl mx-auto px-3 sm:px-6 py-2 sm:py-2.5 flex items-center justify-between gap-2" },
                React.createElement("div", { className: "flex items-center gap-3" },
                    React.createElement(ClubLogo, { className: userRole === 'viewer' ? 'w-9 h-9 sm:w-12 sm:h-12' : 'csv-v74-organizer-logo' }),
                    React.createElement("div", null,
                        React.createElement("div", { className: "flex items-center gap-2" },
                            React.createElement("h1", { className: "font-black text-sm sm:text-lg text-white leading-tight line-clamp-2 sm:line-clamp-none" }, config.name),
                            React.createElement("span", { className: `hidden sm:inline text-[10px] font-bold px-2 py-0.5 rounded-full uppercase ${userRole === 'editor' ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40' : 'bg-red-500/20 text-red-300 border border-red-500/30'}` }, userRole === 'editor' ? 'Organisateur' : 'Spectateur')),
                        React.createElement("div", { className: "flex items-center gap-2 text-[11px] text-amber-400 font-semibold" },
                            React.createElement("span", { className: userRole === 'viewer' ? 'hidden sm:inline' : '' }, "CS La Verpilli\u00E8re 1939"),
                            userRole === 'editor' && cloudStatus !== 'online' && React.createElement("span", { className: "text-slate-400" }, "\u2022"),
                            userRole === 'editor' && cloudStatus !== 'online' && React.createElement("span", { className: "text-slate-400" },
                                cloudStatus === 'online' && React.createElement("span", { className: "w-2 h-2 rounded-full bg-emerald-400 animate-pulse" }),
                                cloudStatus === 'online' ? 'En direct (Cloud)' : (userRole === 'viewer' ? React.createElement("span", null, "Hors ligne") :
                                    React.createElement("button", { onClick: () => setFirebaseModalOpen(true), className: "hover:text-amber-400 underline decoration-dotted text-slate-400 font-medium", title: "Cliquer pour configurer ou reconnecter le Cloud" }, "Mode Local (\u26A1 Reconnecter)")))))),
                React.createElement("div", { className: "flex items-center gap-1.5 sm:gap-2" },
                    userRole === 'editor' && (React.createElement("button", { onClick: () => setShowTimerModal(true), className: "px-2.5 py-1.5 rounded-lg border border-amber-500/60 bg-[#1f080c] hover:bg-[#300c14] text-xs font-black text-amber-300 transition flex items-center gap-1 shadow-md", title: "Ouvrir le chronom\u00E8tre de match" },
                        "\u23F1 ",
                        String(Math.floor(timerSeconds / 60)).padStart(2, '0'),
                        ":",
                        String(timerSeconds % 60).padStart(2, '0'))),
                    userRole === 'editor' && firebase.apps.length &&
                      firebase.auth().currentUser && firebase.auth().currentUser.uid === CSV_APPROVED_ORGANIZER_UID &&
                      React.createElement("a", { href: "./gestion-organisateurs.html", className: "hidden sm:inline-flex min-h-[40px] items-center rounded-lg border border-amber-700/60 px-3 text-xs font-bold text-amber-200" }, "👥 Comptes"),
                    userRole === 'editor' && React.createElement("button", {
                        type: "button", onClick: csvLogoutOrganizer, disabled: csvLogoutBusy,
                        className: "inline-flex shrink-0 items-center justify-center min-h-[40px] w-10 sm:w-auto sm:px-3 rounded-lg border border-amber-600/60 bg-[#1f080c] text-amber-300 hover:bg-[#300c14] focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-300 disabled:opacity-50",
                        title: "Se déconnecter du compte organisateur",
                        "aria-label": "Se déconnecter du compte organisateur"
                    }, React.createElement("span", { className: "text-lg sm:text-sm", "aria-hidden": true }, "⎋"),
                       React.createElement("span", { className: "hidden sm:inline text-xs font-bold ml-1" }, csvLogoutBusy ? "Déconnexion…" : "Se déconnecter")), /* CSV_V72_LOGOUT_MOBILE_UI_COMPACTE */
                    userRole === 'editor' ? (React.createElement("button", { onClick: () => {
                            setUserRole('viewer');
                            if (activeTab === 'config')
                                setActiveTab('matches');
                            showToast('Mode Spectateur activé');
                        }, className: "hidden sm:inline-flex px-2.5 py-1.5 rounded-lg border border-red-900/60 bg-[#1f080c] hover:bg-[#2d0c12] text-xs font-bold text-amber-300 transition", title: "Basculer vers la vue publique spectateur" }, "\uD83D\uDC41 Vue Spectateur")) : (CSV_HOME_MODE !== 'spectator' ? React.createElement("button", { onClick: () => {
                            setPinInput('');
                            setPinError('');
                            setAdminPinModalOpen(true);
                        }, className: "hidden sm:flex px-2.5 py-1.5 rounded-lg border border-amber-600/50 bg-[#1f080c] hover:bg-[#2d0c12] text-xs font-bold text-amber-400 transition items-center gap-1", title: "D\u00E9verrouiller le mode organisateur avec le code PIN" }, "\uD83D\uDD12 Acc\u00E8s Organisateur") : null),
                    React.createElement("button", { onClick: () => setIsShareModalOpen(true), className: `inline-flex px-2.5 sm:px-3 py-2 sm:py-1.5 rounded-lg bg-gradient-to-r from-amber-500 to-amber-600 hover:from-amber-400 text-slate-950 font-black text-xs shadow-md transition flex-shrink-0` }, "Partager"))),
            React.createElement("div", { className: "hidden xl:block border-t border-red-950 bg-black/25" },
                React.createElement("div", { className: "max-w-7xl mx-auto px-4 py-2" }, userRole === 'editor' ? React.createElement("nav", { "aria-label": "Rubriques du tournoi", className: "flex flex-wrap items-center gap-x-5 gap-y-2" }, [{ label: 'PILOTER', tabs: [{ id: 'dashboard', icon: '🏠', text: 'Accueil' }, { id: 'matches', icon: '📅', text: 'Matchs' }] },
                    { label: 'PRÉPARER', tabs: [{ id: 'config', icon: '⚙', text: 'Réglages' }, { id: 'teams', icon: '👥', text: 'Équipes' }] },
                    { label: 'SUIVRE', tabs: [{ id: 'standings', icon: '📊', text: 'Poules' }, ...(config.format !== 'round_robin' ? [{ id: 'bracket', icon: '🏆', text: 'Finales' }] : []), { id: 'finalStandings', icon: '🥇', text: 'Palmarès' }, { id: 'stats', icon: '📈', text: 'Stats' }] }].map(group => React.createElement("div", { key: group.label, className: "flex flex-wrap items-center gap-1.5" },
                    React.createElement("span", { className: "mr-1 text-[10px] font-black tracking-wider text-amber-500/80" }, group.label),
                    group.tabs.map(tab => React.createElement("button", { type: "button", key: tab.id, onClick: () => chooseOrganizerTab(tab.id), "aria-current": activeTab === tab.id ? 'page' : undefined, className: 'min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-bold transition ' + (activeTab === tab.id ? 'bg-amber-500 text-black' : 'text-slate-200 hover:bg-[#35131b]') },
                        tab.icon,
                        " ",
                        tab.text))))) : React.createElement("nav", { "aria-label": "Rubriques spectateur", className: "flex flex-wrap gap-2" }, [{ id: 'home', icon: '🏠', text: 'Accueil' }, { id: 'myTeam', icon: '⭐', text: 'Mon équipe' }, { id: 'teams', icon: '👥', text: 'Équipes' }, { id: 'matches', icon: '📅', text: 'Matchs' }, { id: 'standings', icon: '📊', text: 'Poules' }, ...(config.format !== 'round_robin' ? [{ id: 'bracket', icon: '🏆', text: 'Finales' }] : []), { id: 'finalStandings', icon: '🥇', text: 'Classement final' }, { id: 'stats', icon: '📈', text: 'Statistiques' }].map(tab => React.createElement("button", { type: "button", key: tab.id, onClick: () => tab.id === 'myTeam' ? csvOpenMyTeam() : setActiveTab(tab.id), "aria-current": activeTab === tab.id ? 'page' : undefined, className: 'min-h-[38px] px-3 rounded-lg text-xs font-bold ' + (activeTab === tab.id ? 'bg-amber-500 text-black' : 'text-slate-200 hover:bg-[#35131b]') },
                    tab.icon,
                    " ",
                    tab.text)))))),
        !spectatorSection && userRole === 'viewer' && (React.createElement("nav", { "aria-label": "Navigation spectateur", className: "xl:hidden fixed bottom-0 inset-x-0 z-40 border-t border-amber-900/50 bg-[#21090e]/95 backdrop-blur-lg shadow-[0_-8px_26px_rgba(0,0,0,0.5)]", style: { paddingBottom: 'max(env(safe-area-inset-bottom), 6px)' } },
            React.createElement("div", { className: "flex items-stretch justify-around gap-1 px-2 pt-2" }, [
                { id: 'home', icon: '🏠', text: 'Accueil' },
                { id: 'matches', icon: '📅', text: 'Matchs' },
                { id: 'myTeam', icon: '👟', text: 'Mon équipe' },
                { id: 'standings', icon: '📊', text: 'Poules' },
                ...(config.format !== 'round_robin' ? [{ id: 'bracket', icon: '🏆', text: 'Finales' }] : []),
                { id: 'more', icon: '☰', text: 'Plus' }
            ].map(tab => (React.createElement("button", { type: "button", key: tab.id, "aria-current": activeTab === tab.id ? 'page' : undefined, onClick: () => {
                    if (tab.id === 'myTeam')
                        csvOpenMyTeam();
                    else if (tab.id === 'more')
                        setViewerMoreOpen(v => !v);
                    else {
                        setActiveTab(tab.id);
                        setViewerMoreOpen(false);
                        window.scrollTo({ top: 0, behavior: 'smooth' });
                    }
                }, className: `min-w-0 flex-1 flex flex-col items-center justify-center gap-1 px-1 py-1.5 rounded-xl text-[10px] font-bold touch-manipulation ${activeTab === tab.id ? 'bg-amber-500 text-[#180606]' : 'text-amber-100/80'}` },
                React.createElement("span", { className: "text-xl leading-none", "aria-hidden": "true" }, tab.icon),
                React.createElement("span", { className: "truncate w-full text-center" }, tab.text))))))),
        userRole === 'viewer' && viewerMoreOpen && React.createElement("div", { className: "xl:hidden fixed inset-x-3 z-[49] rounded-xl border border-amber-600/50 bg-[#1c080d] shadow-2xl p-3 grid grid-cols-2 gap-2", style: { bottom: 'calc(85px + env(safe-area-inset-bottom, 0px))' }, role: "region", "aria-label": "Autres vues spectateur" },
            [{ id: 'finalStandings', label: '🥇 Classement final' }, { id: 'stats', label: '⚽ Statistiques' }].map(tab => React.createElement("button", { type: "button", key: tab.id, onClick: () => { setActiveTab(tab.id); setViewerMoreOpen(false); window.scrollTo({ top: 0, behavior: 'smooth' }); }, className: "min-h-[48px] rounded-lg border border-red-900/50 bg-[#2a1014] text-slate-100 font-bold text-xs" }, tab.label)),
            React.createElement("button", { type: "button", onClick: () => setViewerMoreOpen(false), className: "min-h-[48px] rounded-lg border border-red-900/50 bg-[#2a1014] text-amber-200 text-xs" }, "Fermer")),
        userRole === 'editor' && React.createElement("div", { className: "max-w-7xl mx-auto w-full px-3 sm:px-6 pt-2 flex flex-wrap justify-end gap-2" },
            React.createElement("a", {
                href: "./reglages-ecran.html", target: "_blank", rel: "noopener",
                className: "min-h-[42px] inline-flex items-center px-4 rounded-xl bg-[#33141f] border border-amber-800 text-amber-300 text-xs font-bold"
            }, "⚙ Réglages Écran TV"),
            tournament.published === false
                ? React.createElement("button", {
                    type: "button", onClick: () => csvSetTvMode(true),
                    className: "min-h-[42px] px-4 rounded-xl bg-[#33141f] border border-amber-800 text-amber-300 text-xs font-bold"
                }, "📺 Aperçu TV local · tournoi non publié")
                : React.createElement("a", {
                    href: "./ecran.html?" + new URLSearchParams({
                        day: tournament.date, event: tournament.id, category: tournament.category
                    }),
                    target: "_blank", rel: "noopener",
                    className: "min-h-[42px] inline-flex items-center px-4 rounded-xl bg-[#33141f] border border-amber-800 text-amber-300 text-xs font-bold"
                }, "📺 Écran TV · " + tournament.category)),
        userRole === 'editor' && csvTvMode && React.createElement(CsvTvBoard, { tournament, matches, teams, onClose: () => csvSetTvMode(false) }),
        React.createElement(spectatorSection ? "div" : "main", { className: spectatorSection ? "space-y-4" : "flex-1 max-w-7xl mx-auto w-full px-3 sm:px-6 py-4 sm:py-6 pb-28 xl:pb-6" },
            activeTab === 'dashboard' && userRole === 'editor' && (React.createElement("section", { className: "space-y-4", "aria-label": "Tableau de bord organisateur" },
                React.createElement("div", { className: "flex flex-wrap items-center justify-between gap-2" },
                    React.createElement("div", null,
                        React.createElement("h2", { className: "text-xl font-black text-amber-300" }, "\uD83C\uDFE0 Tableau de bord"),
                        React.createElement("p", { className: "text-xs text-slate-400 mt-1" },
                            tournament.category,
                            " \u00B7 ",
                            tournament.date,
                            " \u00B7 Tournoi CSV V",
                            CSV_APP_VERSION)),
                    hubStatus !== 'online' && React.createElement("span", { className: "rounded-full px-3 py-2 border text-xs font-bold text-amber-200 border-amber-900 bg-amber-950/40" }, hubStatus === 'loading' ? '⏳ Synchronisation…' : '⚠ Mode local / connexion à vérifier')),
                React.createElement("div", { className: "grid grid-cols-3 gap-2 sm:gap-4" }, [
                    { label: 'À venir', value: matches.filter(m => m.status !== 'finished' && m.status !== 'live').length, icon: '📅' },
                    { label: 'En direct', value: matches.filter(m => m.status === 'live').length, icon: '🟢' },
                    { label: 'Terminés', value: matches.filter(m => m.status === 'finished').length, icon: '✅' }
                ].map(item => React.createElement("div", { key: item.label, className: "bg-[#190a0d] rounded-xl border border-red-900/60 p-3 sm:p-5 text-center" },
                    React.createElement("div", { className: "text-[11px] text-slate-300" },
                        item.icon,
                        " ",
                        item.label),
                    React.createElement("div", { className: "text-2xl sm:text-3xl text-amber-300 font-black mt-1 tabular-nums" }, item.value)))),
                hubConflictsCount > 0 && React.createElement("button", { type: "button", onClick: onOpenPlanning, className: "w-full text-left rounded-xl border border-rose-700/70 bg-rose-950/40 text-rose-100 text-xs font-semibold p-3" },
                    "\u26A0 ",
                    hubConflictsCount,
                    " conflit(s) potentiel(s) sur les terrains communs \u2014 Voir le planning g\u00E9n\u00E9ral"),
                React.createElement("div", { className: "rounded-xl border border-amber-800/40 bg-[#1b0b10] p-3 space-y-2" },
                    React.createElement("h3", { className: "text-xs font-black text-amber-300" }, "\u26A1 Actions rapides du jour"),
                    React.createElement("div", { className: "grid grid-cols-2 gap-2" },
                        React.createElement("button", { type: "button", onClick: onOpenDayEntry, className: "min-h-[48px] rounded-xl bg-amber-500 text-black text-xs sm:text-sm font-black p-3" }, "\uD83D\uDCDD Saisir les scores"),
                        React.createElement("button", { type: "button", onClick: () => chooseOrganizerTab('matches'), className: "min-h-[48px] rounded-xl bg-[#33121a] border border-amber-700/40 text-amber-200 text-xs sm:text-sm font-bold p-3" }, "\uD83D\uDCC5 Voir les matchs")),
                    React.createElement("p", { className: "text-[11px] text-slate-400" }, "Les terrains, la gestion des journ\u00E9es et les sauvegardes ont leurs propres espaces : aucun bouton en doublon ici.")),
                React.createElement("div", { className: "rounded-2xl border border-red-900/60 bg-[#150709] p-3 sm:p-5 space-y-3" },
                    React.createElement("h3", { className: "text-sm font-black text-amber-300" }, "\uD83D\uDCCD Prochaines rencontres programm\u00E9es"),
                    matches.filter(m => m.status !== 'finished' && m.startTime).sort((a, b) => a.startTime.localeCompare(b.startTime)).slice(0, 6).length === 0 ?
                        React.createElement("p", { className: "text-xs text-slate-400" }, "Aucune rencontre \u00E0 venir dans cette cat\u00E9gorie.") :
                        matches.filter(m => m.status !== 'finished' && m.startTime).sort((a, b) => a.startTime.localeCompare(b.startTime)).slice(0, 6).map(m => {
                            var _a;
                            return React.createElement("div", { key: m.id, className: "flex flex-wrap items-center justify-between gap-2 border-b border-red-950/70 pb-2 text-xs" },
                                React.createElement("span", { className: "font-bold text-amber-300" },
                                    m.startTime,
                                    " \u00B7 ",
                                    m.fieldName || ((_a = fields.find(f => f.id === m.fieldId)) === null || _a === void 0 ? void 0 : _a.name) || 'Terrain'),
                                React.createElement("span", { className: "text-white" },
                                    getTeam(m.team1Id).name,
                                    " \u2014 ",
                                    getTeam(m.team2Id).name),
                                React.createElement("span", { className: "text-slate-300" }, m.status === 'live' ? '🟢 En direct' : 'À venir'));
                        })))),
            activeTab === 'config' && userRole === 'editor' && (React.createElement("div", { className: "space-y-6" },
                csvHasOwnerSession() && React.createElement("section", { className: "rounded-2xl border border-amber-700/50 bg-[#150709] p-4 space-y-3" },
                    React.createElement("h2", { className: "text-base font-black text-amber-300" }, "🏪 Partenaires & informations pratiques"),
                    React.createElement("p", { className: "text-sm text-slate-200" }, "Les partenaires enregistrés s’affichent côté spectateur et sur l’écran TV de cette catégorie."),
                    React.createElement(CsvPartnersEditor, { sponsors: config.sponsors, onSave: csvSaveSponsors,
                        onError: message => showToast(message, 'error') }),
                    tournament.published !== false && config.sponsors?.some(partner => partner?.name) &&
                        React.createElement('a', { className: 'csv-logo-action', target: '_blank', rel: 'noopener',
                            href: './ecran.html?' + new URLSearchParams({ day: tournament.date,
                                event: tournament.id, category: tournament.category, view: 'partners' })
                        }, 'Voir les partenaires sur la TV'),
                    React.createElement("label", { className: "text-xs text-amber-200 block" }, "Buvette, restauration, consignes, stationnement, informations de la journée",
                        React.createElement("textarea", { className: "mt-1 w-full rounded-lg border border-red-900 bg-[#0b0304] p-3 text-sm text-white", rows: 4,
                            value: csvPracticalDraft, onChange: e => csvSetPracticalDraft(e.target.value),
                            placeholder: "Buvette ouverte dès 9 h… / Stationnement… / Consignes…" })),
                    React.createElement("button", { type: "button", onClick: () => csvSaveInfo('practicalInfo', csvPracticalDraft),
                        className: "min-h-[44px] rounded-xl bg-amber-500 px-4 py-2 text-xs font-black text-black" }, "💾 Enregistrer les informations")),

                React.createElement("div", { className: "bg-[#150709] border border-red-950 rounded-2xl p-4 sm:p-6 shadow-xl space-y-6" },
                    React.createElement("div", { className: "flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2" },
                        React.createElement("div", null,
                            React.createElement("h2", { className: "text-lg font-bold text-white mb-1" }, "Param\u00E8tres du Tournoi"),
                            React.createElement("p", { className: "text-xs text-slate-400" }, "Configurez le nom, la formule, les poules multiples, terrains et horaires.")),
                        React.createElement("details", { className: "w-full sm:w-auto rounded-xl border border-rose-900/50 bg-[#220c12] p-2" },
                            React.createElement("summary", { className: "cursor-pointer select-none text-xs font-bold text-rose-200 min-h-[30px] flex items-center" }, "\u26A0 Op\u00E9rations sensibles"),
                            React.createElement("div", { className: "mt-2 flex flex-wrap items-center gap-2" },
                                React.createElement("button", { onClick: handleResetScheduleOnly, className: "px-3 py-1.5 bg-[#25090d] hover:bg-[#380e14] text-amber-400 border border-amber-500/40 rounded-xl text-xs font-bold transition flex items-center gap-1", title: "Effacer le calendrier et les scores des matchs tout en gardant les \u00E9quipes" }, "\uD83D\uDD04 R\u00E9initialiser calendrier"),
                                React.createElement("button", { onClick: handleResetWholeTournament, className: "px-3 py-1.5 bg-rose-950/80 hover:bg-rose-900 text-rose-300 border border-rose-600/50 rounded-xl text-xs font-bold transition flex items-center gap-1", title: "Remettre tout le tournoi \u00E0 z\u00E9ro" }, "\u26A0\uFE0F R\u00E9initialiser tournoi")))),
                    React.createElement("div", { className: "grid grid-cols-1 sm:grid-cols-2 gap-4" },
                        React.createElement("div", null,
                            React.createElement("label", { className: "block text-xs font-bold text-slate-300 uppercase mb-1.5" }, "Nom du Tournoi"),
                            React.createElement("input", { type: "text", value: config.name, onChange: (e) => setConfig({ ...config, name: e.target.value }), className: "w-full bg-[#0b0304] border border-red-900/60 rounded-xl px-3.5 py-2 text-sm text-white focus:outline-none focus:border-amber-500" })),
                        React.createElement("div", { className: "sm:col-span-2" },
                            React.createElement("label", { className: "block text-xs font-bold text-slate-300 uppercase mb-1.5" }, "Formule sportive"),
                            React.createElement("select", { value: config.format, onChange: (e) => setConfig({ ...config, format: e.target.value }), className: "w-full bg-[#0b0304] border border-red-900/60 rounded-xl px-3.5 py-2 text-sm text-white focus:outline-none focus:border-amber-500" },
                                React.createElement("option", { value: "groups_knockout" }, "Poules + phase finale (configurable)"),
                                React.createElement("option", { value: "multi_groups" }, "Plusieurs poules (4/5 ou 2 grandes poules)"),
                                React.createElement("option", { value: "round_robin" }, "Championnat Unique (1 seule poule)"),
                                React.createElement("option", { value: "knockout" }, "Coupe directe (\u00C9limination directe / Bracket)"))),
                        (config.format === 'multi_groups' || config.format === 'groups_knockout') && (React.createElement("div", { className: "sm:col-span-2 bg-[#0b0304] p-3 rounded-xl border border-red-900/60 space-y-2" },
                            React.createElement("label", { className: "flex items-center gap-2 text-xs font-bold text-amber-300" },
                                React.createElement("input", { type: "checkbox", checked: config.autoGroups === true, onChange: e => setConfig({ ...config, autoGroups: e.target.checked }), className: "accent-amber-500" }),
                                "R\u00E9partition automatique en poules adapt\u00E9es \u00E0 la formule"),
                            React.createElement("p", { className: "text-[11px] text-slate-400" }, configuredPoolSizes(teams.length, config)
                                ? `${teams.length} équipes → ${configuredPoolSizes(teams.length, config).length} poules : ${configuredPoolSizes(teams.length, config).join(' / ')} équipes.`
                                : config.poolMode === 'two_large' ? 'Pour 2 grandes poules : 12 à 32 équipes, en nombre pair (6 à 16 par poule).' : 'Pour la formule habituelle : 8 à 32 équipes, en nombre pair.'),
                            React.createElement("label", { className: "flex items-center gap-2 mt-3 text-xs font-bold text-amber-200" },
                                React.createElement("input", { type: "checkbox", checked: config.poolMode === 'two_large', onChange: e => setConfig({ ...config, poolMode: e.target.checked ? 'two_large' : 'standard', autoGroups: true,
                                        numberOfGroups: 2, customGroups: ['Poule A', 'Poule B'] }), className: "accent-amber-500" }),
                                "2 grandes poules de 6 \u00E9quipes ou plus (12 \u00E0 32 \u00E9quipes au total)"),
                            config.poolMode === 'two_large' && React.createElement("p", { className: "text-[11px] text-amber-300" }, "Les 2 poules doivent \u00EAtre de taille \u00E9gale. Utilise \u00AB R\u00E9partir les \u00E9quipes \u00BB pour repartir de la r\u00E9partition actuelle sans conserver d'anciens matchs."),
                            config.poolMode === 'two_large' && userRole === 'editor' && React.createElement("button", { type: "button", onClick: () => {
                                    const sizes = configuredPoolSizes(teams.length, config);
                                    if (!sizes) {
                                        showToast('Il faut 12 à 32 équipes en nombre pair.', 'error');
                                        return;
                                    }
                                    if (matches.length && !window.confirm('Répartir les équipes en 2 grandes poules nécessite de supprimer le calendrier existant et ses résultats. Continuer ?'))
                                        return;
                                    const next = teams.map((t, i) => ({ ...t, group: i < sizes[0] ? 'Poule A' : 'Poule B' }));
                                    setTeams(next);
                                    setMatches([]);
                                    broadcastUpdate(config, fields, next, []);
                                    showToast('Deux grandes poules équilibrées : génère maintenant le calendrier.');
                                }, className: "rounded-lg border border-amber-600/60 bg-amber-950/40 px-3 py-2 text-xs font-bold text-amber-200" }, "\u2194 R\u00E9partir les \u00E9quipes en 2 poules"),
                            !config.autoGroups && React.createElement("p", { className: "text-[11px] text-amber-400" }, "Active la r\u00E9partition automatique pour obtenir le bon nombre de poules. Les affectations manuelles \u00E9quilibr\u00E9es seront conserv\u00E9es."))),
                        (config.format === 'multi_groups' || config.format === 'groups_knockout') && activeGroupNames.length === 2 && (React.createElement("div", { className: "sm:col-span-2 bg-[#0b0304] border border-amber-900/40 rounded-xl p-3 space-y-2" },
                            React.createElement("label", { className: "block text-xs font-bold text-amber-300", htmlFor: "csv-two-pool-mode" }, "\uD83C\uDFC6 Formule de la phase finale \u2014 2 poules"),
                            React.createElement("select", { id: "csv-two-pool-mode", value: config.twoPoolFinalMode || 'cross', onChange: e => setConfig({ ...config, twoPoolFinalMode: e.target.value, hasPlayoffs: true, hasConsolation: true }), className: "w-full bg-[#160608] border border-red-900/70 rounded-lg p-3 text-sm text-white" },
                                React.createElement("option", { value: "cross" }, "Demi-finales crois\u00E9es : 1er A\u20132e B, 1er B\u20132e A"),
                                React.createElement("option", { value: "same_rank" }, "Classement direct : 1er A\u20131er B, 2e A\u20132e B, etc.")),
                            React.createElement("p", { className: "text-[11px] text-slate-400" },
                                config.twoPoolFinalMode === 'same_rank'
                                    ? '1ers : titre (places 1-2) · 2es : places 3-4 · 3es : places 5-6 · 4es : places 7-8 · 5es : places 9-10 si besoin. Les matchs de rang sont isolés de la phase de poules.'
                                    : 'Les deux premiers de chaque poule disputent les demi-finales. Les autres équipes jouent leurs matchs de classement.',
                                ' ',
                                "Le choix s'applique lors de la g\u00E9n\u00E9ration du prochain calendrier : sauvegarde les r\u00E9sultats avant de r\u00E9g\u00E9n\u00E9rer."))),
                        React.createElement("div", { className: "sm:col-span-2 bg-[#0b0304] p-3.5 rounded-xl border border-red-900/60 space-y-2.5" },
                            React.createElement("span", { className: "text-xs font-bold text-amber-300 uppercase tracking-wider block" }, "Phases Finales & Matchs de Classement"),
                            React.createElement("div", { className: "flex flex-col sm:flex-row gap-4" },
                                React.createElement("label", { className: "flex items-center gap-2 cursor-pointer text-xs text-white" },
                                    React.createElement("input", { type: "checkbox", checked: (_a = config.hasPlayoffs) !== null && _a !== void 0 ? _a : true, onChange: (e) => setConfig({ ...config, hasPlayoffs: e.target.checked }), className: "w-4 h-4 rounded accent-amber-500" }),
                                    React.createElement("span", { className: "font-semibold" }, "Activer la Phase Finale Principale (\u00C9limination directe / Titre)")),
                                React.createElement("label", { className: "flex items-center gap-2 cursor-pointer text-xs text-white" },
                                    React.createElement("input", { type: "checkbox", checked: (_b = config.hasConsolation) !== null && _b !== void 0 ? _b : true, onChange: (e) => setConfig({ ...config, hasConsolation: e.target.checked }), className: "w-4 h-4 rounded accent-amber-500" }),
                                    React.createElement("span", { className: "font-semibold" }, "Matchs de classement (3e contre 3e, 4e contre 4e, 5e contre 5e)"))))),
                    React.createElement("div", { className: "pt-4 border-t border-red-950" },
                        React.createElement("h3", { className: "text-sm font-bold text-amber-400 uppercase tracking-wider mb-3" }, "Horaires & Pauses (Menus D\u00E9roulants)"),
                        React.createElement("div", { className: "grid grid-cols-2 sm:grid-cols-4 gap-3" },
                            React.createElement("div", { className: "bg-[#0b0304] p-3 rounded-xl border border-red-950" },
                                React.createElement("span", { className: "text-[11px] font-bold text-slate-400 block mb-1" }, "Coup d'envoi"),
                                React.createElement("select", { value: config.startTime, onChange: (e) => setConfig({ ...config, startTime: e.target.value }), className: "w-full bg-[#160608] border border-red-900/60 rounded-lg p-1.5 text-xs text-white font-mono font-bold" }, ['08:00', '08:30', '09:00', '09:15', '09:30', '10:00', '10:30', '11:00', '13:00', '13:30', '14:00'].map(h => (React.createElement("option", { key: h, value: h }, h))))),
                            React.createElement("div", { className: "bg-[#0b0304] p-3 rounded-xl border border-red-950" },
                                React.createElement("span", { className: "text-[11px] font-bold text-slate-400 block mb-1" }, "Dur\u00E9e match (min)"),
                                React.createElement("select", { value: config.duration, onChange: (e) => {
                                        const val = parseInt(e.target.value, 10) || 15;
                                        setConfig({ ...config, duration: val });
                                        setTimerTotalMinutes(val);
                                        setTimerSeconds(val * 60);
                                    }, className: "w-full bg-[#160608] border border-red-900/60 rounded-lg p-1.5 text-xs text-white font-mono font-bold" }, [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 20, 22, 25].map(d => (React.createElement("option", { key: d, value: d },
                                    d,
                                    " minutes"))))),
                            React.createElement("div", { className: "bg-[#0b0304] p-3 rounded-xl border border-red-950" },
                                React.createElement("span", { className: "text-[11px] font-bold text-slate-400 block mb-1" }, "Pause rotation (min)"),
                                React.createElement("select", { value: config.breakDuration, onChange: (e) => {
                                        const requested = Number(e.target.value);
                                        const nextPause = Number.isFinite(requested) ? Math.max(0, requested) : 5;
                                        setConfig(old => ({ ...old, breakDuration: nextPause }));
                                        // Écriture ciblée : ne jamais renvoyer/écraser les scores et
                                        // les matchs enregistrés par un autre organisateur.
                                        if (dbRef.current && cloudStatus === 'online' && !isRemoteUpdate.current) {
                                            dbRef.current.collection('tournaments').doc(tournamentDocId(tournament.id))
                                                .set({ config: { breakDuration: nextPause }, updatedAt: new Date().toISOString() }, { merge: true })
                                                .catch(err => showToast('Pause modifiée localement, mais pas synchronisée : ' + err.message, 'error'));
                                        }
                                    }, className: "w-full bg-[#160608] border border-red-900/60 rounded-lg p-1.5 text-xs text-white font-mono font-bold" }, [0, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20].map(p => (React.createElement("option", { key: p, value: p },
                                    p,
                                    " minutes")))),
                                React.createElement("p", { className: "mt-1 text-[10px] text-slate-400" }, "Appliqu\u00E9e apr\u00E8s les matchs de cette cat\u00E9gorie. Pour un planning d\u00E9j\u00E0 cr\u00E9\u00E9, relance la pr\u00E9visualisation de l'alternance puis confirme.")),
                            React.createElement("div", { className: "bg-[#0b0304] p-3 rounded-xl border border-red-950" },
                                React.createElement("div", { className: "flex items-center justify-between mb-1" },
                                    React.createElement("span", { className: "text-[11px] font-bold text-slate-400" }, "Pause repas"),
                                    React.createElement("input", { type: "checkbox", checked: config.hasLunchBreak, onChange: (e) => setConfig({ ...config, hasLunchBreak: e.target.checked }), className: "accent-amber-500" })),
                                config.hasLunchBreak ? (React.createElement("div", { className: "flex gap-1" },
                                    React.createElement("select", { value: config.lunchStart, onChange: (e) => setConfig({ ...config, lunchStart: e.target.value }), className: "w-1/2 bg-[#160608] border border-red-900/60 rounded-lg p-1 text-[10px] text-white font-mono" }, ['11:30', '12:00', '12:15', '12:30', '12:45', '13:00'].map(t => (React.createElement("option", { key: t, value: t }, t)))),
                                    React.createElement("select", { value: config.lunchEnd, onChange: (e) => setConfig({ ...config, lunchEnd: e.target.value }), className: "w-1/2 bg-[#160608] border border-red-900/60 rounded-lg p-1 text-[10px] text-white font-mono" }, ['13:00', '13:15', '13:30', '13:45', '14:00', '14:30'].map(t => (React.createElement("option", { key: t, value: t }, t)))))) : (React.createElement("span", { className: "text-[11px] text-slate-500 italic" }, "D\u00E9sactiv\u00E9e"))))),
                    React.createElement("div", { className: "pt-4 border-t border-red-950" },
                        React.createElement("h3", { className: "text-sm font-bold text-amber-400 uppercase tracking-wider mb-3" },
                            "Terrains Disponibles (",
                            fields.length,
                            ")"),
                        React.createElement("div", { className: "flex gap-2 mb-3" },
                            React.createElement("input", { type: "text", placeholder: "Nouveau terrain (ex: Terrain Honneur, City-stade...)", value: newFieldName, onChange: (e) => setNewFieldName(e.target.value), onKeyDown: (e) => e.key === 'Enter' && handleAddField(), className: "flex-1 bg-[#0b0304] border border-red-900/60 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-500" }),
                            React.createElement("button", { onClick: handleAddField, className: "px-4 py-2 bg-gradient-to-r from-red-900 to-red-800 text-amber-300 font-bold rounded-xl text-xs border border-amber-500/30" }, "+ Ajouter")),
                        React.createElement("div", { className: "grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5" }, fields.map((f, i) => (React.createElement("div", { key: f.id, className: "bg-[#0b0304] border border-red-950 p-2.5 rounded-xl flex items-center justify-between gap-2" },
                            React.createElement("span", { className: "text-xs font-bold text-white" },
                                "\uD83C\uDFDF ",
                                f.name,
                                " ",
                                React.createElement("span", { className: "font-normal text-amber-300" },
                                    "\u00B7 ",
                                    matches.filter(m => m.fieldId === f.id).length,
                                    " matchs")),
                            React.createElement("button", { onClick: () => handleRemoveField(f.id), className: "text-slate-500 hover:text-rose-400 text-xs px-2 py-1" }, "\u2715"))))),
                        React.createElement("div", { className: "flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl border border-amber-900/30 p-3 bg-[#1b090d]" },
                            React.createElement("span", { className: "text-xs text-slate-300" }, "\u2696 R\u00E9partir au mieux les matchs non commenc\u00E9s sur les terrains disponibles, sans toucher aux finales ni aux r\u00E9sultats."),
                            React.createElement("button", { type: "button", onClick: rebalanceFieldSchedule, className: "shrink-0 rounded-lg border border-amber-700/50 px-3 py-2 text-xs font-bold text-amber-300 hover:bg-[#321218]" }, "\u2696 \u00C9quilibrer les terrains"))),
                    React.createElement("div", { className: "pt-4 border-t border-red-950 flex flex-col sm:flex-row items-center justify-between gap-3" },
                        React.createElement("span", { className: "text-xs text-slate-400 font-medium" },
                            teams.length,
                            " \u00E9quipes \u2022 ",
                            fields.length,
                            " terrains \u2022 ",
                            matches.length,
                            " matchs"),
                        React.createElement("button", { onClick: generateSchedule, className: "w-full sm:w-auto px-6 py-3 bg-gradient-to-r from-amber-500 via-amber-400 to-yellow-500 hover:from-amber-400 text-slate-950 font-black rounded-xl text-sm shadow-xl active:scale-95 transition" }, "\u26A1 G\u00E9n\u00E9rer le Calendrier Officiel"))))),
            activeTab === 'teams' && (React.createElement("div", { className: "space-y-6" },
                userRole === 'editor' && (React.createElement("div", { className: "bg-[#150709] border border-red-950 rounded-2xl p-4 sm:p-5 shadow-xl space-y-4" },
                    React.createElement("h2", { className: "text-sm font-bold text-amber-400 uppercase tracking-wider" }, "Inscrire une \u00C9quipe"),
                    React.createElement("div", { className: "flex flex-col sm:flex-row gap-3" },
                        React.createElement("input", { type: "text", placeholder: "Nom du club ou de l'\u00E9quipe (ex: CS La Verpilli\u00E8re U11)...", value: newTeamName, onChange: (e) => setNewTeamName(e.target.value), onKeyDown: (e) => e.key === 'Enter' && handleAddTeam(), className: "flex-1 bg-[#0b0304] border border-red-900/60 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-amber-500" }),
                        React.createElement("div", { className: "flex items-center gap-1.5 self-center" }, TEAM_COLORS.map(c => (React.createElement("button", { key: c, onClick: () => setSelectedColor(c), style: { backgroundColor: c }, className: `w-6 h-6 rounded-full border-2 transition ${selectedColor === c ? 'scale-110 border-white ring-2 ring-amber-400' : 'border-transparent opacity-80'}` })))),
                        React.createElement("button", { onClick: handleAddTeam, className: "px-5 py-2 bg-gradient-to-r from-amber-500 to-amber-600 text-slate-950 font-bold rounded-xl text-xs" }, "+ Ajouter")))),
                React.createElement("div", { className: "grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4" }, teams.map((t, idx) => {
                    var _a;
                    return (React.createElement("div", { key: t.id, className: "bg-[#150709] border border-red-950 rounded-2xl p-4 shadow-xl flex flex-col justify-between" },
                        React.createElement("div", null,
                            React.createElement("div", { className: "flex items-center justify-between pb-3 border-b border-red-950/80 mb-3" },
                                React.createElement("div", { className: "flex items-center gap-2.5" },
                                    React.createElement(CsvTeamLogo, { team: t, size: 36 }),
                                    React.createElement("div", null,
                                        React.createElement("div", { className: "flex items-center gap-1.5" },
                                            React.createElement("h3", { className: "font-bold text-white text-sm" }, t.name),
                                            userRole === 'editor' && (React.createElement("button", { onClick: () => {
                                                    setEditingTeamNameModal(t);
                                                    setEditTeamNameInput(t.name);
                                                }, className: "text-amber-400 hover:text-amber-300 text-xs p-1", title: "Modifier le nom de l'\u00E9quipe" }, "\u270F\uFE0F"))),
                                        React.createElement("span", { className: "text-[10px] text-amber-400 font-medium" },
                                            "\u00C9quipe #",
                                            idx + 1))),
                                userRole === 'editor' && (React.createElement("button", { onClick: () => handleRemoveTeam(t.id), className: "text-slate-500 hover:text-rose-400 p-1 text-xs" }, "\u2715"))),
                            userRole === 'editor' && csvHasOwnerSession() && React.createElement("div", { className: "mb-3" }, React.createElement(CsvLogoPicker, {
                                    value: t.logoUrl, label: t.name, onChange: value => csvUpdateTeamLogo(t.id, value),
                                    onError: message => showToast(message, 'error')
                                })),
                            React.createElement("div", { className: "mb-3" },
                                React.createElement("span", { className: "text-[11px] font-semibold text-slate-400 block mb-1" },
                                    "Joueurs (",
                                    ((_a = t.players) === null || _a === void 0 ? void 0 : _a.length) || 0,
                                    ") :"),
                                React.createElement("div", { className: "flex flex-wrap gap-1" }, t.players && t.players.length > 0 ? (t.players.map((p, pIdx) => (React.createElement("span", { key: pIdx, className: "text-[11px] bg-[#23090d] border border-red-950 text-slate-300 px-2 py-0.5 rounded flex items-center gap-1" },
                                    p,
                                    userRole === 'editor' && (React.createElement("button", { onClick: () => handleRemovePlayerFromTeam(t.id, pIdx), className: "text-slate-500 hover:text-rose-400 font-bold ml-1" }, "\u2715")))))) : (React.createElement("span", { className: "text-xs text-slate-600 italic" }, "Aucun joueur renseign\u00E9")))),
                            React.createElement("button", { onClick: () => setSelectedTeamSchedule(t), className: "w-full py-1.5 bg-[#20080c] hover:bg-[#300c13] text-amber-300 border border-amber-500/30 rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5 mb-2" }, "\uD83D\uDCC5 Voir le calendrier de l'\u00E9quipe")),
                        userRole === 'editor' && (React.createElement("div", { className: "pt-2 border-t border-red-950 flex gap-1.5" },
                            React.createElement("textarea", { rows: 3, placeholder: "Un joueur par ligne (ou noms s\u00E9par\u00E9s par virgules / points-virgules)...", "aria-label": `Ajouter plusieurs joueurs à ${t.name}`, value: newPlayerInputs[t.id] || '', onChange: (e) => setNewPlayerInputs(previous => ({ ...previous, [t.id]: e.target.value })), className: "flex-1 min-w-0 bg-[#0b0304] border border-red-900/60 text-xs text-white px-2 py-1 rounded-lg focus:outline-none focus:border-amber-500 resize-y" }),
                            React.createElement("button", { onClick: () => handleAddPlayerToTeam(t.id, newPlayerInputs[t.id]), className: "px-2.5 py-1 bg-gradient-to-r from-red-900 to-red-800 text-amber-300 text-xs font-bold rounded-lg border border-amber-500/30" }, "+")))));
                })))),
            inlineTeamSchedule && React.createElement("label", { className: "grid gap-2 text-sm font-bold text-amber-200" },
                savedViewerTeam ? "Changer d’équipe" : "Choisir mon équipe",
                React.createElement("select", { value: savedViewerTeam ? viewerTeamId : "", onChange: e => setViewerTeamId(e.target.value), className: "min-h-[50px] w-full max-w-lg rounded-xl border border-red-900 bg-[#0c0406] px-3 text-white" },
                    React.createElement("option", { value: "", disabled: true }, "Choisir une équipe…"),
                    teams.slice().sort((a, b) => a.name.localeCompare(b.name, 'fr')).map(t =>
                        React.createElement("option", { key: t.id, value: t.id }, t.name)))),
            userRole === 'viewer' && teamPickerOpen && React.createElement("div", { className: "fixed inset-0 z-[110] bg-black/90 flex items-center justify-center p-3 sm:p-6" },
                React.createElement("div", { className: "w-full max-w-lg rounded-2xl border border-amber-500/50 bg-[#16080b] p-4 sm:p-6 space-y-4 shadow-2xl", role: "dialog", "aria-modal": "true", "aria-label": "Choisir son \u00E9quipe" },
                    React.createElement("div", { className: "flex items-center justify-between gap-2" },
                        React.createElement("h2", { className: "text-lg font-bold text-amber-300" }, "\uD83D\uDC5F Calendrier de mon \u00E9quipe"),
                        React.createElement("button", { type: "button", "aria-label": "Fermer", onClick: () => setTeamPickerOpen(false), className: "min-w-[44px] min-h-[44px] text-slate-200 text-xl" }, "\u2715")),
                    React.createElement("p", { className: "text-xs text-slate-400" }, "S\u00E9lectionne ton \u00E9quipe pour voir ses horaires, terrains, adversaires et scores."),
                    React.createElement("select", { value: viewerTeamId, onChange: e => setViewerTeamId(e.target.value), "aria-label": "\u00C9quipe", className: "min-h-[50px] w-full rounded-xl border border-red-900 bg-[#0c0406] text-white px-3 py-2 text-sm" },
                        React.createElement("option", { value: "" }, "Choisir une \u00E9quipe\u2026"),
                        teams.slice().sort((a, b) => a.name.localeCompare(b.name, 'fr')).map(t => React.createElement("option", { key: t.id, value: t.id }, t.name))),
                    React.createElement("button", { type: "button", disabled: !teams.some(t => t.id === viewerTeamId), onClick: () => { setTeamPickerOpen(false); setSelectedTeamSchedule(teams.find(t => t.id === viewerTeamId)); }, className: "min-h-[50px] w-full rounded-xl bg-amber-500 text-[#150506] font-black text-sm disabled:opacity-40" }, "\uD83D\uDCC5 Voir mon calendrier"))),
            selectedTeamSchedule && (React.createElement("div", { className: inlineTeamSchedule ? "" : "fixed inset-0 bg-black/90 backdrop-blur-sm z-[100] flex items-center justify-center p-2 sm:p-5" },
                React.createElement("div", { className: "bg-[#150709] border border-amber-500/60 rounded-2xl w-full p-4 sm:p-6 space-y-4" + (inlineTeamSchedule ? "" : " max-w-2xl shadow-2xl max-h-[94dvh] overflow-y-auto overscroll-contain") },
                    React.createElement("div", { className: "flex items-center justify-between gap-2 flex-wrap pb-3 border-b border-red-950" },
                        React.createElement("div", { className: "flex items-center gap-2" },
                            React.createElement(CsvTeamLogo, { team: selectedTeamSchedule, size: 38 }),
                            React.createElement("div", null,
                                React.createElement("h3", { className: "font-bold text-white text-sm sm:text-base" }, selectedTeamSchedule.name),
                                React.createElement("span", { className: "text-xs text-amber-400 font-medium" }, "Calendrier officiel"))),
                        !spectatorSection && userRole === 'viewer' && React.createElement("button", {
                            type: "button", className: "min-h-[44px] px-2 font-bold text-amber-300 text-sm",
                            onClick: () => { setSelectedTeamSchedule(null); setTeamPickerOpen(true); }
                        }, "Changer d’équipe"),
                        !inlineTeamSchedule && React.createElement("button", { onClick: () => setSelectedTeamSchedule(null), className: "text-slate-400 hover:text-white p-1" }, "\u2715")),
                    (() => {
                        const teamMatches = sortedMatchesForTeam(matches, selectedTeamSchedule.id);
                        const analysis = teamScheduleDiagnostics(teamMatches);
                        if (teamMatches.length === 0) {
                            return React.createElement("div", { className: "text-center py-8 text-xs text-slate-400 italic" }, "Aucun match programm\u00E9 pour le moment.");
                        }
                        return (React.createElement("div", { className: "space-y-2.5" },
                            React.createElement(CsvTeamOverview, { team: selectedTeamSchedule, teams, matches, config, groups: activeGroupNames }),
                            analysis.rows.map(({ match: m, rest, warning }, index) => {
                            const isT1 = m.team1Id === selectedTeamSchedule.id;
                            const opp = getTeam(isT1 ? m.team2Id : m.team1Id);
                            return (React.createElement("div", { key: m.id, className: "bg-[#0b0304] border border-red-950 p-3 rounded-xl flex flex-col gap-1.5" },
                                React.createElement("div", { className: "flex justify-between items-start gap-2 text-[11px] text-slate-400" },
                                    React.createElement("span", { className: "font-mono text-amber-400 font-bold" },
                                        "#",
                                        index + 1,
                                        " \u00B7 ",
                                        m.startTime || '--:--',
                                        m.endTime ? '–' + m.endTime : '',
                                        " \u00B7 ",
                                        m.fieldName || 'Terrain'),
                                    React.createElement("span", { className: "px-2 py-0.5 rounded text-[10px] font-bold bg-red-950 text-amber-300" },
                                        m.group ? `${m.group} • ` : '',
                                        m.stage || 'Match')),
                                React.createElement("div", { className: "flex justify-between items-center gap-2" },
                                    React.createElement("div", { className: "flex items-center gap-2 min-w-0" },
                                        React.createElement("span", { className: "text-xs text-slate-400" }, "vs"),
                                        React.createElement("span", { className: "font-bold text-white text-xs sm:text-sm break-words" }, opp.name)),
                                    React.createElement("div", { className: "bg-[#18080a] px-2.5 py-1 rounded font-mono font-bold text-white text-xs border border-red-900 flex-shrink-0" }, m.score1 != null && m.score2 != null ? `${m.score1} - ${m.score2}` : 'VS')),
                                React.createElement("div", { className: "flex flex-wrap items-center justify-between gap-1 text-[11px]" },
                                    React.createElement("span", { className: m.status === 'live' ? 'text-emerald-400 font-bold' : m.status === 'finished' ? 'text-amber-300' : 'text-cyan-300' }, m.status === 'live' ? '● En direct' : m.status === 'finished' ? '✓ Terminé' : 'À venir'),
                                    userRole === 'editor' && rest !== null && React.createElement("span", { className: warning ? 'text-amber-300 font-semibold' : 'text-slate-400' },
                                        warning === 'overlap' ? '⚠ Horaires qui se chevauchent' : `Repos depuis le match précédent : ${rest} min`,
                                        warning === 'quick' ? ' ⚠' : warning === 'long' ? ' ⏳' : ''))));
                        })));
                    })(),
                    !inlineTeamSchedule && React.createElement("div", { className: "pt-2 flex justify-end" },
                        React.createElement("button", { onClick: () => setSelectedTeamSchedule(null), className: "px-4 py-2 bg-gradient-to-r from-amber-500 to-amber-600 text-slate-950 font-bold rounded-xl text-xs" }, "Fermer"))))),
            activeTab === 'home' && userRole === 'viewer' && React.createElement(CsvVisualHome, {
                tournament, matches, teams, fields, config, onNavigate: setActiveTab,
                onChooseTeam: csvOpenMyTeam
            }),
            activeTab === 'matches' && (React.createElement("div", { className: "space-y-4 sm:space-y-6" },
                userRole === 'viewer' && (Boolean(config.practicalInfo) || (Array.isArray(config.sponsors) && config.sponsors.length > 0)) &&
                    React.createElement("section", { className: "rounded-2xl border border-red-900/60 bg-[#150709] p-4 space-y-3" },
                        React.createElement("h2", { className: "text-sm font-black text-amber-300" }, "📍 Infos & partenaires du CSV"),
                        config.practicalInfo && React.createElement("p", { className: "text-sm text-slate-200 whitespace-pre-wrap" }, config.practicalInfo),
                        Array.isArray(config.sponsors) && React.createElement("div", { className: "flex flex-wrap gap-3" },
                            config.sponsors.map((sp, i) => React.createElement("div", { key: i, className: "rounded-xl border border-amber-900/50 p-3 bg-[#0b0304] flex items-center gap-2" },
                                csvSafeLogoUrl(sp.logoUrl) && React.createElement("img", { src: csvSafeLogoUrl(sp.logoUrl),
                                    alt: "Logo " + sp.name, loading: "lazy", referrerPolicy: "no-referrer", className: "w-12 h-12 rounded-lg object-contain bg-white" }),
                                sp.url && /^https:\/\//i.test(sp.url) ? React.createElement("a", { href: sp.url, target: "_blank", rel: "noopener noreferrer",
                                    className: "text-sm text-amber-300 underline" }, sp.name) :
                                    React.createElement("span", { className: "text-sm text-white font-bold" }, sp.name || 'Partenaire'))))),

                React.createElement("div", { className: "flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3" },
                    React.createElement("div", null,
                        React.createElement("h2", { className: "text-base sm:text-lg font-bold text-white" }, userRole === 'viewer' ? '⚽ Matchs et résultats' : 'Calendrier & Scores'),
                        React.createElement("span", { className: "text-xs text-slate-400" }, "Suivez les r\u00E9sultats en direct ou ventil\u00E9s par terrain.")),
                    React.createElement("div", { className: "bg-[#150709] border border-red-950 rounded-xl p-1 flex self-stretch sm:self-auto" },
                        React.createElement("button", { type: "button", onClick: () => setScheduleViewMode('chrono'), className: `flex-1 sm:flex-initial px-4 py-1.5 rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5 ${scheduleViewMode === 'chrono' ? 'bg-gradient-to-r from-amber-500 to-amber-600 text-slate-950 font-black shadow' : 'text-slate-400 hover:text-white'}` }, "\u23F1 Vue Chrono"),
                        React.createElement("button", { type: "button", onClick: () => setScheduleViewMode('fields'), className: `flex-1 sm:flex-initial px-4 py-1.5 rounded-lg text-xs font-bold transition flex items-center justify-center gap-1.5 ${scheduleViewMode === 'fields' ? 'bg-gradient-to-r from-amber-500 to-amber-600 text-slate-950 font-black shadow' : 'text-slate-400 hover:text-white'}` }, "\uD83C\uDFDF Par Terrain"))),
                React.createElement("div", { className: "grid grid-cols-1 sm:grid-cols-3 gap-2 rounded-xl border border-red-900/50 bg-[#16080b] p-3" },
                    React.createElement("label", { className: "text-xs text-amber-300" }, "🏟 Terrain",
                        React.createElement("select", { className: "mt-1 w-full min-h-[42px] rounded-lg bg-[#0b0304] border border-red-900 px-2 text-white", value: csvFieldFilter, onChange: e => csvSetFieldFilter(e.target.value) },
                            React.createElement("option", { value: "all" }, "Tous les terrains"),
                            fields.map(f => React.createElement("option", { key: f.id, value: f.id }, f.name)))),
                    React.createElement("label", { className: "text-xs text-amber-300" }, "📊 Poule / phase",
                        React.createElement("select", { className: "mt-1 w-full min-h-[42px] rounded-lg bg-[#0b0304] border border-red-900 px-2 text-white", value: csvGroupFilter, onChange: e => csvSetGroupFilter(e.target.value) },
                            React.createElement("option", { value: "all" }, "Toutes les phases"),
                            [...new Set(matches.map(m => m.group).filter(Boolean))].map(g => React.createElement("option", { key: g, value: g }, g)))),
                    React.createElement("label", { className: "text-xs text-amber-300" }, "🔎 Équipe / horaire / match",
                        React.createElement("input", { type: "search", className: "mt-1 w-full min-h-[42px] rounded-lg bg-[#0b0304] border border-red-900 px-2 text-white", placeholder: "Rechercher un club...", value: csvSearch, onChange: e => csvSetSearch(e.target.value) }))),
                userRole === 'viewer' && (React.createElement("div", { className: "xl:hidden grid grid-cols-3 gap-2", role: "group", "aria-label": "Filtrer les matchs sur t\u00E9l\u00E9phone et tablette" }, [
                    ['upcoming', 'À venir'], ['live', 'En direct'], ['finished', 'Terminés']
                ].map(([id, label]) => (React.createElement("button", { type: "button", key: id, onClick: () => setMobileMatchFilter(id), "aria-pressed": mobileMatchFilter === id, className: `csv-mobile-filter min-h-[44px] rounded-xl border px-2 py-2 text-xs sm:text-sm font-bold touch-manipulation transition ${mobileMatchFilter === id
                        ? (id === 'live' ? 'bg-emerald-600 border-emerald-400 text-white' : 'bg-amber-500 border-amber-500 text-[#160606]')
                        : 'bg-[#17070b] text-slate-300 border-red-900/50'}` },
                    React.createElement("span", { className: "inline-flex items-center justify-center gap-1.5" },
                        id === 'live' && React.createElement("span", { "aria-hidden": "true", className: "w-2 h-2 rounded-full bg-emerald-400" }),
                        label,
                        React.createElement("span", { className: "opacity-75 text-[10px] sm:text-xs tabular-nums" }, matches.filter(m => id === 'finished' ? m.status === 'finished' : id === 'live' ? m.status === 'live' : m.status !== 'finished' && m.status !== 'live').length))))))),
                userRole === 'editor' &&
                    React.createElement("div", { className: "bg-[#150709] border border-red-950 rounded-xl p-3 space-y-2" },
                        React.createElement("div", { className: "flex items-center justify-between gap-2" },
                            React.createElement("div", { className: "text-xs text-slate-300 font-semibold" },
                                "\u23F1 Cr\u00E9neaux r\u00E9serv\u00E9s ",
                                React.createElement("span", { className: "text-slate-500 font-normal" }, "(aucun match en parall\u00E8le)")),
                            userRole === 'editor' && matches.some(m => m.id === 'ko-final' || m.stage === 'Grande Finale') &&
                                React.createElement("button", { type: "button", onClick: reorderFinalMatches, className: "text-[11px] text-amber-300 border border-amber-900/50 rounded-md px-2 py-1", title: "R\u00E9organiser sans effacer les scores de poule" }, "\uD83C\uDFC6 Finales en dernier"),
                            userRole === 'editor' && React.createElement("button", { type: "button", onClick: () => { var _a; setReservedFieldId(((_a = fields[0]) === null || _a === void 0 ? void 0 : _a.id) || ''); setShowReservedSlotEditor(v => !v); }, className: "text-[11px] text-slate-400 hover:text-amber-300 border border-red-950 rounded-md px-2 py-1" }, showReservedSlotEditor ? 'Fermer' : '+ Réserver')),
                        userRole === 'editor' && showReservedSlotEditor && (React.createElement("div", { className: "grid grid-cols-2 md:grid-cols-5 gap-2 pt-2 border-t border-red-950" },
                            React.createElement("label", { className: "text-[11px] text-slate-400" },
                                "Intitul\u00E9",
                                React.createElement("input", { type: "text", value: reservedTitle, onChange: e => setReservedTitle(e.target.value), className: "mt-1 w-full bg-[#0b0304] border border-red-950 text-white rounded-md px-2 py-1.5", placeholder: "Finale" })),
                            React.createElement("label", { className: "text-[11px] text-slate-400" },
                                "D\u00E9but",
                                React.createElement("input", { type: "time", value: reservedStart, onChange: e => setReservedStart(e.target.value), className: "mt-1 w-full bg-[#0b0304] border border-red-950 text-white rounded-md px-2 py-1.5" })),
                            React.createElement("label", { className: "text-[11px] text-slate-400" },
                                "Dur\u00E9e (min)",
                                React.createElement("input", { type: "number", min: "5", max: "180", step: "5", value: reservedDuration, onChange: e => setReservedDuration(e.target.value), className: "mt-1 w-full bg-[#0b0304] border border-red-950 text-white rounded-md px-2 py-1.5" })),
                            React.createElement("label", { className: "text-[11px] text-slate-400" },
                                "Terrain",
                                React.createElement("select", { value: reservedFieldId, onChange: e => setReservedFieldId(e.target.value), className: "mt-1 w-full bg-[#0b0304] border border-red-950 text-white rounded-md px-2 py-1.5" }, fields.map(f => React.createElement("option", { key: f.id, value: f.id }, f.name)))),
                            React.createElement("button", { type: "button", onClick: saveEmptyReservedSlot, className: "self-end bg-amber-500 hover:bg-amber-400 text-black text-xs font-bold rounded-md px-3 py-2" }, "R\u00E9server"))),
                        reservedSlots.map(slot => (React.createElement("div", { key: slot.id, className: "rounded-md bg-[#0b0304] border border-amber-800/30 px-3 py-2 flex flex-wrap items-center gap-2 text-xs" },
                            React.createElement("span", { className: "text-amber-300 font-semibold" },
                                "\uD83D\uDD12 ",
                                slot.startTime,
                                "\u2013",
                                slot.endTime,
                                " \u00B7 ",
                                slot.title),
                            React.createElement("span", { className: "text-slate-400" },
                                slot.fieldName,
                                " \u00B7 tous terrains indisponibles"),
                            userRole === 'editor' && React.createElement("div", { className: "flex flex-wrap items-center gap-2 ml-auto" },
                                React.createElement("select", { className: "bg-[#150709] text-slate-200 border border-red-950 rounded px-2 py-1 max-w-[210px]", value: reservedAssignChoices[slot.id] || '', onChange: e => setReservedAssignChoices(p => ({ ...p, [slot.id]: e.target.value })) },
                                    React.createElement("option", { value: "" }, "Laisser vide"),
                                    matches.map(m => React.createElement("option", { key: m.id, value: m.id },
                                        m.stage || 'Match',
                                        " : ",
                                        getTeam(m.team1Id).name,
                                        " \u2013 ",
                                        getTeam(m.team2Id).name))),
                                reservedAssignChoices[slot.id] && React.createElement("button", { type: "button", onClick: () => assignMatchToReservedSlot(slot.id), className: "text-amber-300 underline" }, "Affecter"),
                                React.createElement("button", { type: "button", onClick: () => deleteReservedSlot(slot.id), className: "text-slate-500 hover:text-rose-300", title: "Lib\u00E9rer le cr\u00E9neau" }, "\u2715"))))),
                        matches.filter(m => m.exclusive).map(m => (React.createElement("div", { key: m.id, className: "text-xs text-slate-400 px-2" },
                            "\uD83C\uDFC6 ",
                            m.startTime,
                            "\u2013",
                            m.endTime,
                            " \u00B7 ",
                            m.stage,
                            " \u2014 ",
                            React.createElement("span", { className: "text-amber-300" }, "Match seul sur tous les terrains"))))),
                matches.length === 0 ? (React.createElement("div", { className: "text-center py-16 bg-[#150709] rounded-2xl border border-red-950 text-slate-400 text-sm" }, "Aucun match programm\u00E9 pour cette cat\u00E9gorie.")) : visibleMatches.length === 0 ? (React.createElement("div", { className: "text-center py-10 bg-[#150709] rounded-2xl border border-red-950 text-slate-300 text-sm", role: "status" },
                    React.createElement("div", { className: "text-3xl mb-2" }, mobileMatchFilter === 'live' ? '🟢' : mobileMatchFilter === 'finished' ? '🏁' : '📅'),
                    mobileMatchFilter === 'live' ? 'Aucun match en direct actuellement.'
                        : mobileMatchFilter === 'finished' ? 'Aucun match terminé pour le moment.'
                            : 'Aucun match à venir pour le moment.')) : scheduleViewMode === 'fields' ? (
                /* VUE PAR TERRAIN */
                React.createElement("div", { className: "grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 sm:gap-6" }, fields.map(f => {
                    const fMatches = visibleMatches.filter(m => m.fieldId === f.id)
                        .sort(sortVisibleMatches);
                    return (React.createElement("div", { key: f.id, className: "bg-[#150709] border border-red-950 rounded-2xl p-4 shadow-xl flex flex-col" },
                        React.createElement("div", { className: "flex items-center justify-between pb-3 mb-3 border-b border-red-950" },
                            React.createElement("span", { className: "font-bold text-white text-sm" },
                                "\uD83C\uDFDF ",
                                f.name),
                            React.createElement("span", { className: "text-[11px] bg-[#25090d] text-amber-300 px-2 py-0.5 rounded-full font-mono font-bold" },
                                fMatches.length,
                                " match(s)")),
                        React.createElement("div", { className: "space-y-2.5 flex-1 overflow-y-auto max-h-[700px]" },
                            userRole === 'editor' && reservedSlots.filter(b => b.fieldId === f.id).map(b => (React.createElement("div", { key: b.id, className: "rounded-lg p-2 border border-dashed border-amber-800/40 text-xs text-amber-300 bg-amber-950/10" },
                                "\uD83D\uDD12 ",
                                b.startTime,
                                "\u2013",
                                b.endTime,
                                " \u00B7 ",
                                b.title,
                                " ",
                                React.createElement("span", { className: "text-slate-400" }, "(tous terrains r\u00E9serv\u00E9s)")))),
                            fMatches.map(m => {
                                const t1 = getTeam(m.team1Id);
                                const t2 = getTeam(m.team2Id);
                                return (React.createElement("div", { key: m.id, onClick: () => {
                                        if (userRole === 'editor') {
                                            setEditingMatch(JSON.parse(JSON.stringify(m)));
                                            setGoalTeamId(m.team1Id || '');
                                            setCardTeamId(m.team1Id || '');
                                        }
                                    }, className: `csv-v74-calendar-card p-2.5 sm:p-3 rounded-xl border bg-[#0b0304] border-red-950 transition flex flex-col gap-1.5 ${userRole === 'editor' ? 'cursor-pointer hover:border-amber-500/50' : ''}` },
                                    React.createElement("div", { className: "flex justify-between items-center text-[10px] sm:text-[11px] text-slate-400" },
                                        React.createElement("span", { className: "font-mono text-amber-400 font-bold" },
                                            m.startTime || '--:--',
                                            " - ",
                                            m.endTime || '--:--'),
                                        React.createElement("span", { className: "px-1.5 py-0.5 rounded text-[9px] sm:text-[10px] csv-v74-calendar-label font-bold bg-red-950 text-amber-300" },
                                            calendarLabel(m))),
                                    React.createElement("div", { className: "flex items-center justify-between gap-1 py-1" },
                                        React.createElement("div", { className: "flex items-center gap-1.5 flex-1 min-w-0" },
                                            React.createElement(CsvTeamLogo, { team: t1, size: 26 }),
                                            React.createElement("span", { className: "font-bold text-white text-xs sm:text-sm truncate" }, t1.name)),
                                        React.createElement("div", { className: "bg-[#18080a] px-2 py-0.5 rounded border border-red-900 font-mono font-black text-amber-300 text-xs sm:text-sm flex-shrink-0 whitespace-nowrap min-w-[48px] text-center shadow-inner" }, m.score1 !== null && m.score2 !== null ? `${m.score1} - ${m.score2}` : 'VS'),
                                        React.createElement("div", { className: "flex items-center justify-end gap-1.5 flex-1 min-w-0 text-right" },
                                            React.createElement("span", { className: "font-bold text-white text-xs sm:text-sm truncate" }, t2.name),
                                            React.createElement(CsvTeamLogo, { team: t2, size: 26 }))),
                                    React.createElement("div", { className: "flex justify-between items-center pt-1 border-t border-red-950/60 text-[9px] sm:text-[10px]" },
                                        React.createElement("span", { className: m.status === 'live' ? 'text-emerald-400 font-black animate-pulse' : m.status === 'pending' ? 'text-amber-100 font-bold' : 'text-amber-300 font-bold' }, m.status === 'live' ? '● En direct' : m.status === 'finished' ? 'Terminé' : 'À venir'),
                                        userRole === 'editor' && (React.createElement("div", { className: "flex items-center gap-1" },
                                            React.createElement("button", { type: "button", onClick: (e) => { e.preventDefault(); e.stopPropagation(); openMoveMatch(m.id); }, className: "inline-flex items-center justify-center w-8 h-8 sm:w-7 sm:h-7 rounded-md border border-amber-700/30 bg-black/30 text-amber-300 hover:text-amber-100 hover:bg-amber-900/30 text-base cursor-pointer touch-manipulation relative z-10", title: "D\u00E9placer le match (heure ou terrain)", "aria-label": "D\u00E9placer le match" }, "\u2194"),
                                            React.createElement("button", { onClick: (e) => { e.stopPropagation(); handleMoveMatchOrder(m.id, 'up'); }, className: "text-slate-400 hover:text-amber-300 px-1 py-0.5 rounded bg-black/40 font-bold", title: "Avancer dans l'ordre" }, "\u25B2"),
                                            React.createElement("button", { onClick: (e) => { e.stopPropagation(); handleMoveMatchOrder(m.id, 'down'); }, className: "text-slate-400 hover:text-amber-300 px-1 py-0.5 rounded bg-black/40 font-bold", title: "Reculer dans l'ordre" }, "\u25BC"),
                                            React.createElement("span", { className: "text-amber-400/80 ml-1" }, "\u270F\uFE0F Saisir"))))));
                            }))));
                }))) : (
                /* VUE CHRONO */
                React.createElement("div", { className: "grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5 sm:gap-4" }, visibleMatches.slice()
                    .sort(sortVisibleMatches).map(m => {
                    const t1 = getTeam(m.team1Id);
                    const t2 = getTeam(m.team2Id);
                    return (React.createElement("div", { key: m.id, onClick: () => {
                            if (userRole === 'editor') {
                                setEditingMatch(JSON.parse(JSON.stringify(m)));
                                setGoalTeamId(m.team1Id || '');
                                setCardTeamId(m.team1Id || '');
                            }
                        }, className: `csv-v74-calendar-card p-3 sm:p-3.5 rounded-xl border transition flex flex-col justify-between ${m.id === 'ko-final' ? 'bg-amber-950/20 border-amber-500/70' : m.id === 'ko-bronze' ? 'bg-[#211016] border-amber-700/50' : 'bg-[#150709] border-red-950'} ${userRole === 'editor' ? 'cursor-pointer hover:border-amber-500/50' : ''}` },
                        React.createElement("div", { className: "csv-v74-calendar-meta flex justify-between items-center text-[10px] sm:text-xs text-slate-400 mb-1.5" },
                            React.createElement("span", { className: "csv-v74-calendar-time font-mono text-amber-400 font-bold" },
                                m.startTime || '--:--',
                                m.endTime ? `–${m.endTime}` : ''),
                            React.createElement("span", { className: "csv-v74-calendar-field" }, m.fieldName || "Terrain"),
                            React.createElement("div", { className: "csv-v74-calendar-phase flex items-center gap-1.5" },
                                userRole === 'editor' && (React.createElement("div", { className: "flex items-center gap-1 mr-1" },
                                    React.createElement("button", { type: "button", onClick: (e) => { e.preventDefault(); e.stopPropagation(); openMoveMatch(m.id); }, className: "inline-flex items-center justify-center w-8 h-8 sm:w-7 sm:h-7 rounded-md border border-amber-700/30 bg-black/30 text-amber-300 hover:text-amber-100 hover:bg-amber-900/30 text-base cursor-pointer touch-manipulation relative z-10", title: "D\u00E9placer le match (heure ou terrain)", "aria-label": "D\u00E9placer le match" }, "\u2194"),
                                    React.createElement("button", { onClick: (e) => { e.stopPropagation(); handleMoveMatchOrder(m.id, 'up'); }, className: "text-slate-400 hover:text-amber-300 px-1 py-0.5 rounded bg-black/40 font-bold text-xs", title: "Monter dans l'ordre chronologique" }, "\u25B2"),
                                    React.createElement("button", { onClick: (e) => { e.stopPropagation(); handleMoveMatchOrder(m.id, 'down'); }, className: "text-slate-400 hover:text-amber-300 px-1 py-0.5 rounded bg-black/40 font-bold text-xs", title: "Descendre dans l'ordre chronologique" }, "\u25BC"))),
                                React.createElement("span", { className: "px-1.5 py-0.5 rounded text-[9px] sm:text-[10px] csv-v74-calendar-label font-bold bg-red-950 text-amber-300" },
                                    calendarLabel(m)),
                                React.createElement("span", { className: m.status === 'live' ? 'text-emerald-400 font-black animate-pulse' : m.status === 'pending' ? 'text-amber-100 font-bold' : 'text-amber-300 font-bold' }, m.status === 'live' ? '● Live' : m.status === 'finished' ? 'Terminé' : 'À venir'))),
                        React.createElement("div", { className: "csv-v74-calendar-teams flex items-center justify-between gap-1 py-1" },
                            React.createElement("div", { className: "flex items-center gap-1.5 flex-1 min-w-0" },
                                React.createElement(CsvTeamLogo, { team: t1, size: 28 }),
                                React.createElement("span", { className: "font-bold text-white text-xs sm:text-sm truncate" }, t1.name)),
                            React.createElement("div", { className: "bg-[#0b0304] px-2.5 py-1 rounded border border-red-950 font-mono font-black text-white text-xs sm:text-base flex-shrink-0 whitespace-nowrap min-w-[54px] text-center shadow-md" }, m.score1 !== null && m.score2 !== null ? `${m.score1} - ${m.score2}` : 'VS'),
                            React.createElement("div", { className: "flex items-center justify-end gap-1.5 flex-1 min-w-0 text-right" },
                                React.createElement("span", { className: "font-bold text-white text-xs sm:text-sm truncate" }, t2.name),
                                React.createElement(CsvTeamLogo, { team: t2, size: 28 }))),
                        userRole === 'editor' && (React.createElement("button", { type: "button", className: "sm:hidden mt-2 min-h-[44px] w-full rounded-lg border border-amber-600/30 bg-amber-950/30 text-amber-200 text-xs font-bold touch-manipulation", onClick: e => { e.stopPropagation(); setEditingMatch(JSON.parse(JSON.stringify(m))); setGoalTeamId(m.team1Id || ''); setCardTeamId(m.team1Id || ''); } }, "\u270F\uFE0F Saisir ou modifier ce match")),
                        userRole === 'editor' && m.mvp && (React.createElement("div", { className: "mt-1.5 pt-1 border-t border-red-950/70 text-[11px] text-amber-300" },
                            "\u2B50 Homme du Match : ",
                            React.createElement("strong", { className: "text-white" }, m.mvp)))));
                }))))),
            activeTab === 'standings' && (React.createElement("div", { className: "space-y-6" },
                React.createElement("div", { className: "flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2" },
                    React.createElement("div", null,
                        React.createElement("h2", { className: "text-lg font-bold text-white mb-1" }, "Classement & Gestion des Poules"),
                        React.createElement("p", { className: "text-xs text-slate-400" }, "Composez vos poules librement, d\u00E9placez les clubs et suivez les points en direct."))),
                userRole === 'editor' && (React.createElement("div", { className: "bg-[#150709] border-2 border-amber-500/50 rounded-2xl p-4 sm:p-5 shadow-xl space-y-4" },
                    React.createElement("div", { className: "flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2 pb-3 border-b border-red-950" },
                        React.createElement("div", null,
                            React.createElement("span", { className: "text-xs font-black text-amber-300 uppercase tracking-wider flex items-center gap-1.5" },
                                "\u2699\uFE0F Gestionnaire Libre des Poules (",
                                activeGroupNames.length,
                                ")"),
                            React.createElement("span", { className: "text-[11px] text-slate-400" }, "Cr\u00E9ez, renommez vos poules et d\u00E9placez chaque \u00E9quipe \u00E0 votre convenance.")),
                        React.createElement("div", { className: "flex items-center gap-2 w-full sm:w-auto" },
                            React.createElement("input", { type: "text", placeholder: "Nom (ex: Poule C, Poule Or...)", value: newCustomGroupName, onChange: (e) => setNewCustomGroupName(e.target.value), onKeyDown: (e) => e.key === 'Enter' && handleAddCustomGroup(), className: "bg-[#0b0304] border border-red-900 rounded-lg px-2.5 py-1 text-xs text-white placeholder-slate-500" }),
                            React.createElement("button", { onClick: handleAddCustomGroup, className: "px-3 py-1 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black rounded-lg text-xs whitespace-nowrap" }, "+ Cr\u00E9er Poule"))),
                    React.createElement("div", { className: "flex flex-wrap gap-2" }, activeGroupNames.map(grp => (React.createElement("div", { key: grp, className: "bg-[#0b0304] border border-red-900/60 rounded-xl px-3 py-1.5 flex items-center gap-2" },
                        React.createElement("span", { className: "text-xs font-bold text-amber-300" }, grp),
                        React.createElement("span", { className: "text-[10px] text-slate-400 font-mono" },
                            "(",
                            teams.filter(t => (t.group || activeGroupNames[0]) === grp).length,
                            " \u00E9q.)"),
                        React.createElement("button", { onClick: () => {
                                const promptName = window.prompt(`Renommer la poule "${grp}" :`, grp);
                                if (promptName)
                                    handleRenameGroup(grp, promptName);
                            }, className: "text-slate-400 hover:text-amber-300 text-xs px-1", title: "Renommer la poule" }, "\u270F\uFE0F"),
                        activeGroupNames.length > 1 && (React.createElement("button", { onClick: () => handleRemoveCustomGroup(grp), className: "text-slate-500 hover:text-rose-400 text-xs px-1 font-bold", title: "Supprimer cette poule" }, "\u2715")))))),
                    React.createElement("div", { className: "pt-2 border-t border-red-950/80" },
                        React.createElement("span", { className: "text-[11px] font-bold text-slate-300 block mb-2 uppercase" }, "Affecter chaque \u00E9quipe \u00E0 la poule voulue :"),
                        React.createElement("div", { className: "grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2" }, teams.map(t => {
                            const currentGrp = t.group || activeGroupNames[0];
                            return (React.createElement("div", { key: t.id, className: "bg-[#0b0304] border border-red-950 p-2 rounded-xl flex items-center justify-between gap-1.5" },
                                React.createElement("div", { className: "flex items-center gap-1.5 min-w-0" },
                                    React.createElement(CsvTeamLogo, { team: t, size: 24 }),
                                    React.createElement("span", { className: "font-bold text-white text-xs truncate" }, t.name)),
                                React.createElement("select", { value: currentGrp, onChange: (e) => handleAssignTeamToGroup(t.id, e.target.value), className: "bg-[#18080a] border border-red-900/60 text-[10px] font-bold text-amber-300 rounded px-1.5 py-1 focus:outline-none focus:border-amber-500" }, activeGroupNames.map(grp => (React.createElement("option", { key: grp, value: grp }, grp))))));
                        }))))),
                config.format === 'round_robin' ? (React.createElement("div", { className: "csv-v74-pool-card bg-[#150709] border border-red-950 rounded-2xl p-4 sm:p-5 shadow-xl" },
                    React.createElement("h3", { className: "font-bold text-amber-400 text-sm uppercase mb-3" }, "Poule Unique"),
                    React.createElement(StandingsTable, { standings: calculateStandings('Poule Unique') }))) : (React.createElement("div", { className: "grid grid-cols-1 lg:grid-cols-2 gap-6" }, activeGroupNames.map(gName => (React.createElement("div", { key: gName, className: "csv-v74-pool-card bg-[#150709] border border-red-950 rounded-2xl p-4 sm:p-5 shadow-xl" },
                    React.createElement("div", { className: "flex justify-between items-center mb-3" },
                        React.createElement("h3", { className: "font-bold text-amber-400 text-sm uppercase" }, gName),
                        React.createElement("span", { className: "text-[10px] bg-amber-500/10 text-amber-300 px-2 py-0.5 rounded-full font-bold" },
                            "Top ",
                            config.qualifiersPerGroup || 2,
                            " Qualifi\u00E9s")),
                    React.createElement(StandingsTable, { standings: calculateStandings(gName) })))))))),
            activeTab === 'finalStandings' && (() => {
                const finalTable = buildFinalStandings(teams, matches, activeGroupNames, config);
                return (React.createElement("div", { className: "bg-[#150709] border border-red-950 rounded-2xl p-4 sm:p-6 shadow-xl space-y-4" },
                    React.createElement("div", null,
                        React.createElement("h2", { className: "text-xl font-black text-amber-300" }, "\uD83C\uDFC6 Classement final du tournoi"),
                        React.createElement("p", { className: "text-xs text-slate-400 mt-1" }, finalTable.finished ? 'Tous les matchs du calendrier sont terminés.' :
                            'Classement provisoire : les positions évolueront jusqu’à la fin des matchs.'),
                        React.createElement("p", { className: "text-xs text-slate-500 mt-1" }, "Qualifications, finales et matchs de classement pris en compte. Les \u00E9quipes d\u00E9plac\u00E9es conservent leurs points de poule.")),
                    React.createElement("div", { className: "overflow-x-auto" },
                        React.createElement("table", { className: "w-full text-left text-xs sm:text-sm" },
                            React.createElement("thead", null,
                                React.createElement("tr", { className: "border-b border-red-900 text-amber-300 uppercase text-[11px]" },
                                    React.createElement("th", { className: "py-3 px-2" }, "Place"),
                                    React.createElement("th", { className: "py-3 px-2" }, "\u00C9quipe"),
                                    React.createElement("th", { className: "py-3 px-2" }, "Poule"),
                                    React.createElement("th", { className: "py-3 px-2 text-center" }, "Pts poule"),
                                    React.createElement("th", { className: "py-3 px-2" }, "Indication"))),
                            React.createElement("tbody", { className: "divide-y divide-red-950/60" }, finalTable.rows.map(r => (React.createElement("tr", { key: r.team.id, className: r.position <= 3 ? 'bg-amber-500/5' : '' },
                                React.createElement("td", { className: "py-3 px-2 font-black text-amber-300" }, r.position === 1 ? '🥇' : r.position === 2 ? '🥈' : r.position === 3 ? '🥉' : `${r.position}e`),
                                React.createElement("td", { className: "py-3 px-2 font-bold text-white" },
                                    React.createElement(CsvTeamLogo, { team: r.team, size: 26 }),
                                    r.team.name),
                                React.createElement("td", { className: "py-3 px-2 text-slate-400" }, r.group),
                                React.createElement("td", { className: "py-3 px-2 text-amber-200 text-center font-bold" }, r.points),
                                React.createElement("td", { className: "py-3 px-2 text-slate-400" }, r.exact ? r.description : (r.level > 0 ? 'Phase finale' : 'Classement de poule'))))))))));
            })(),
            activeTab === 'bracket' && React.createElement(CsvVisualFinals, {
                matches, teams,
                onEditMatch: userRole === 'editor' ? match => {
                    setEditingMatch(JSON.parse(JSON.stringify(match)));
                    setGoalTeamId(match.team1Id || '');
                    setCardTeamId(match.team1Id || '');
                } : undefined
            }),
            activeTab === 'stats' && (React.createElement("div", { className: "space-y-6" },
                React.createElement("div", null,
                    React.createElement("h2", { className: "text-lg font-bold text-white mb-1" }, "\uD83D\uDD25 Statistiques du Tournoi"),
                    React.createElement("p", { className: "text-xs text-slate-400" }, "Performances globales, meilleurs buteurs et r\u00E9compenses.")),
                React.createElement("div", { className: "grid grid-cols-2 sm:grid-cols-4 gap-3" },
                    React.createElement("div", { className: "bg-[#150709] border border-red-950 p-3.5 rounded-xl text-center" },
                        React.createElement("span", { className: "text-[11px] text-slate-400 block" }, "Buts Totaux"),
                        React.createElement("span", { className: "text-2xl font-black text-amber-400" }, stats.totalGoals),
                        React.createElement("span", { className: "text-[10px] text-slate-500 block" }, "scores enregistr\u00E9s, y compris en direct")),
                    React.createElement("div", { className: "bg-[#150709] border border-red-950 p-3.5 rounded-xl text-center" },
                        React.createElement("span", { className: "text-[11px] text-slate-400 block" }, "Matchs termin\u00E9s"),
                        React.createElement("span", { className: "text-2xl font-black text-emerald-400" },
                            stats.completedMatches,
                            " / ",
                            stats.totalMatches)),
                    React.createElement("div", { className: "bg-[#150709] border border-red-950 p-3.5 rounded-xl text-center" },
                        React.createElement("span", { className: "text-[11px] text-slate-400 block" }, "Moyenne Buts / Match"),
                        React.createElement("span", { className: "text-2xl font-black text-cyan-400" }, stats.averageGoals.toFixed(1)),
                        React.createElement("span", { className: "text-[10px] text-slate-500 block" },
                            "sur ",
                            stats.scoredMatches,
                            " match(s) avec score")),
                    React.createElement("div", { className: "bg-[#150709] border border-red-950 p-3.5 rounded-xl text-center" },
                        React.createElement("span", { className: "text-[11px] text-slate-400 block" }, "Cartons"),
                        React.createElement("span", { className: "text-2xl font-black text-rose-400" }, stats.totalCards))),
                React.createElement("div", { className: "grid grid-cols-1 md:grid-cols-2 gap-4" },
                    React.createElement("div", { className: "bg-[#150709] border border-red-950 rounded-2xl p-4 shadow-xl" },
                        React.createElement("h3", { className: "text-sm font-bold text-amber-400 uppercase tracking-wider mb-3" }, "\u26BD Meilleurs Buteurs"),
                        stats.topScorers.length === 0 ? (React.createElement("p", { className: "text-xs text-slate-500 italic py-4 text-center" }, "Aucun buteur enregistr\u00E9 pour le moment.")) : (React.createElement("div", { className: "space-y-2" }, stats.topScorers.map((s, idx) => (React.createElement("div", { key: idx, className: "flex items-center justify-between p-2.5 bg-[#0b0304] rounded-xl border border-red-950 text-xs" },
                            React.createElement("div", { className: "flex items-center gap-2" },
                                React.createElement("span", { className: `w-5 h-5 rounded flex items-center justify-center font-bold ${idx === 0 ? 'bg-amber-400 text-slate-950' : 'bg-red-950 text-amber-300'}` }, idx + 1),
                                React.createElement("div", null,
                                    React.createElement("span", { className: "font-bold text-white block" }, s.player),
                                    React.createElement("span", { className: "text-[10px] text-slate-400" }, getTeam(s.teamId).name))),
                            React.createElement("span", { className: "font-mono font-black text-amber-400 text-sm" },
                                s.count,
                                " but(s)"))))))),
                    userRole === 'editor' && React.createElement("div", { className: "bg-[#150709] border border-red-950 rounded-2xl p-4 shadow-xl" },
                        React.createElement("h3", { className: "text-sm font-bold text-amber-400 uppercase tracking-wider mb-3" }, "\u2B50 Hommes du Match (MVP)"),
                        stats.topMvps.length === 0 ? (React.createElement("p", { className: "text-xs text-slate-500 italic py-4 text-center" }, "Aucun MVP d\u00E9sign\u00E9 pour le moment.")) : (React.createElement("div", { className: "space-y-2" }, stats.topMvps.map((mvp, idx) => (React.createElement("div", { key: idx, className: "flex items-center justify-between p-2.5 bg-[#0b0304] rounded-xl border border-red-950 text-xs" },
                            React.createElement("div", { className: "flex items-center gap-2" },
                                React.createElement("span", { className: "text-amber-400" }, "\u2B50"),
                                React.createElement("div", null,
                                    React.createElement("span", { className: "font-bold text-white block" }, mvp.player),
                                    React.createElement("span", { className: "text-[10px] text-slate-400" }, mvp.teamId ? getTeam(mvp.teamId).name : 'Club non renseigné'))),
                            React.createElement("span", { className: "font-mono font-bold text-amber-300 bg-amber-500/10 px-2 py-0.5 rounded text-[11px]" },
                                mvp.count,
                                " fois"))))))))))),
        adminPinModalOpen && React.createElement("div", { className: "fixed inset-0 bg-black/85 backdrop-blur-sm z-50 flex items-center justify-center p-3" },
            React.createElement("div", { className: "bg-[#150709] border border-amber-500/70 rounded-2xl max-w-sm w-full max-h-[92dvh] overflow-y-auto p-5 space-y-3 shadow-2xl" },
                React.createElement("h3", { className: "text-amber-300 font-black" }, "🔒 Accès organisateur"),
                React.createElement("p", { className: "text-xs text-slate-300" }, "Connexion par compte Firebase vérifié. Le code PIN historique ne déverrouille plus les modifications."),
                React.createElement("label", { className: "block text-xs text-slate-300" }, "E-mail Firebase",
                    React.createElement("input", { type: "email", autoComplete: "username", value: secureEmail, onChange: e => setSecureEmail(e.target.value), className: "mt-1 w-full min-h-[44px] rounded-lg border border-amber-800 bg-black/40 text-white p-2" })),
                React.createElement("label", { className: "block text-xs text-slate-300" }, "Mot de passe Firebase",
                    React.createElement("input", { type: "password", autoComplete: "current-password", value: securePassword, onChange: e => setSecurePassword(e.target.value), className: "mt-1 w-full min-h-[44px] rounded-lg border border-amber-800 bg-black/40 text-white p-2" })),
                pinError && React.createElement("p", { role: "alert", className: "text-xs text-rose-400" }, pinError),
                React.createElement("button", { type: "button", disabled: secureBusy || !secureEmail || !securePassword, onClick: secureFirebaseLogin, className: "w-full min-h-[44px] rounded-lg bg-emerald-700 text-white font-black text-sm disabled:opacity-40" }, secureBusy ? "Connexion…" : "Se connecter"),
                React.createElement("button", { type: "button", onClick: () => setAdminPinModalOpen(false), className: "w-full min-h-[42px] rounded-lg border border-amber-900 text-slate-300 text-xs" }, "Annuler"))),
        isShareModalOpen && (React.createElement("div", { className: inlineTeamSchedule ? "" : "fixed inset-0 bg-black/90 backdrop-blur-sm z-[100] flex items-center justify-center p-2 sm:p-5" },
            React.createElement("div", { className: "bg-[#150709] border border-red-900 rounded-2xl max-w-md w-full p-4 sm:p-6 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto" },
                React.createElement("div", { className: "flex justify-between items-center pb-3 border-b border-red-950" },
                    React.createElement("h3", { className: "font-bold text-white text-base" }, "Partage du Tournoi"),
                    React.createElement("button", { onClick: () => setIsShareModalOpen(false), className: "text-slate-400 hover:text-white p-1" }, "\u2715")),
                React.createElement("div", { className: "bg-white p-4 rounded-xl flex flex-col items-center justify-center shadow-inner" },
                    React.createElement("img", { src: `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(buildShareUrl(selectedQrType))}`, alt: "QR Code", className: "w-48 h-48 object-contain" }),
                    React.createElement("div", { className: "flex gap-2 mt-3" },
                        React.createElement("button", { onClick: () => setSelectedQrType('viewer'), className: `px-3 py-1 rounded-lg text-xs font-bold ${selectedQrType === 'viewer' ? 'bg-amber-500 text-slate-950' : 'bg-slate-200 text-slate-700'}` }, "QR Journ\u00E9e"),
                        userRole === 'editor' && (React.createElement("button", { onClick: () => setSelectedQrType('editor'), className: `px-3 py-1 rounded-lg text-xs font-bold ${selectedQrType === 'editor' ? 'bg-red-900 text-white' : 'bg-slate-200 text-slate-700'}` }, "QR Admin")))),
                React.createElement("button", { onClick: printQrPoster, className: "w-full py-2 bg-gradient-to-r from-red-900 to-red-800 text-amber-300 font-bold rounded-xl text-xs border border-amber-500/30 flex items-center justify-center gap-2" }, "\uD83D\uDDA8 Imprimer l'Affiche QR Code A4 (Buvette & Terrains)"),
                userRole === 'editor' && React.createElement("p", { className: "text-[11px] text-amber-200 bg-amber-950/30 border border-amber-900/50 p-2 rounded-lg" }, "\uD83D\uDCC5 Le lien et le QR spectateur affichent uniquement les cat\u00E9gories de cette date. La journ\u00E9e doit \u00EAtre publi\u00E9e pour \u00EAtre visible sur les t\u00E9l\u00E9phones des parents."),
                React.createElement("div", { className: "space-y-2" },
                    React.createElement("div", { className: "p-3 bg-[#0b0304] rounded-xl border border-red-950" },
                        React.createElement("span", { className: "text-[11px] font-bold text-amber-400 block mb-1" },
                            "Lien spectateur \u2014 journ\u00E9e du ",
                            csvReadableDay(tournament.date)),
                        React.createElement("div", { className: "flex gap-2" },
                            React.createElement("input", { type: "text", readOnly: true, value: buildShareUrl('viewer'), className: "flex-1 bg-[#150709] border border-red-950 text-[10px] text-slate-300 px-2 py-1 rounded" }),
                            React.createElement("button", { onClick: () => copyToClipboard(buildShareUrl('viewer'), 'viewer'), className: "px-3 py-1 bg-amber-500 text-slate-950 font-bold rounded text-xs" }, copiedLinkType === 'viewer' ? 'Copié !' : 'Copier'))),
                    userRole === 'editor' && (React.createElement("div", { className: "p-3 bg-[#0b0304] rounded-xl border border-red-950" },
                        React.createElement("span", { className: "text-[11px] font-bold text-red-400 block mb-1" }, "Lien Admin (Organisateurs)"),
                        React.createElement("div", { className: "flex gap-2" },
                            React.createElement("input", { type: "text", readOnly: true, value: buildShareUrl('editor'), className: "flex-1 bg-[#150709] border border-red-950 text-[10px] text-slate-300 px-2 py-1 rounded" }),
                            React.createElement("button", { onClick: () => copyToClipboard(buildShareUrl('editor'), 'editor'), className: "px-3 py-1 bg-red-900 text-amber-300 font-bold rounded text-xs border border-amber-500/30" }, copiedLinkType === 'editor' ? 'Copié !' : 'Copier'))))),
                userRole === 'editor' && (React.createElement("button", { onClick: () => { setIsShareModalOpen(false); setFirebaseModalOpen(true); }, className: "w-full py-2 bg-[#1f080c] text-amber-300 border border-amber-500/30 rounded-xl text-xs font-bold" }, "\u26A1 Configurer la Synchronisation Cloud (Firebase)"))))),
        showTimerModal && (React.createElement("div", { className: "fixed inset-0 bg-black/85 backdrop-blur-sm z-50 flex items-center justify-center p-3" },
            React.createElement("div", { className: "bg-[#150709] border-2 border-amber-500/80 rounded-3xl max-w-sm w-full p-6 space-y-5 text-center shadow-2xl" },
                React.createElement("div", { className: "flex justify-between items-center pb-2 border-b border-red-950" },
                    React.createElement("h3", { className: "font-black text-amber-400 text-base flex items-center gap-2" }, "\u23F1 Chronom\u00E8tre Officiel"),
                    React.createElement("button", { onClick: () => setShowTimerModal(false), className: "text-slate-400 hover:text-white font-bold p-1" }, "\u2715")),
                React.createElement("div", { className: "py-6 bg-[#0b0304] rounded-2xl border border-red-900 shadow-inner" },
                    React.createElement("div", { className: "text-5xl sm:text-6xl font-mono font-black text-amber-300 tracking-wider" },
                        String(Math.floor(timerSeconds / 60)).padStart(2, '0'),
                        ":",
                        String(timerSeconds % 60).padStart(2, '0')),
                    React.createElement("span", { className: "text-xs text-slate-400 block mt-2 font-semibold" },
                        "Dur\u00E9e param\u00E9tr\u00E9e : ",
                        timerTotalMinutes,
                        " minutes")),
                React.createElement("div", { className: "flex gap-2" },
                    React.createElement("button", { onClick: () => setTimerRunning(!timerRunning), className: `flex-1 py-3 rounded-xl font-black text-sm transition shadow-lg ${timerRunning
                            ? 'bg-rose-600 hover:bg-rose-500 text-white'
                            : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'}` }, timerRunning ? '⏸ Pause' : '▶ Démarrer'),
                    React.createElement("button", { onClick: () => {
                            setTimerRunning(false);
                            setTimerSeconds(timerTotalMinutes * 60);
                            showToast('Chronomètre réinitialisé');
                        }, className: "px-4 py-3 bg-[#25090d] hover:bg-[#380e14] text-amber-300 border border-amber-500/40 rounded-xl font-bold text-xs" }, "\uD83D\uDD04 Remise \u00E0 z\u00E9ro")),
                React.createElement("div", { className: "pt-2 space-y-3" },
                    React.createElement("label", { htmlFor: "csv-timer-duration", className: "text-xs text-amber-300 font-bold block" }, "Dur\u00E9e du chronom\u00E8tre (1 \u00E0 25 min)"),
                    React.createElement("select", { id: "csv-timer-duration", value: timerTotalMinutes, onChange: (e) => {
                            const m = Math.max(1, Math.min(25, Number(e.target.value) || 1));
                            setTimerRunning(false);
                            setTimerTotalMinutes(m);
                            setTimerSeconds(m * 60);
                        }, className: "w-full min-h-[48px] text-center rounded-xl bg-[#0b0304] text-white font-black border border-amber-500/60 px-3" }, Array.from({ length: 25 }, (_, i) => i + 1).map(m => React.createElement("option", { key: m, value: m },
                        m,
                        " minute",
                        m > 1 ? 's' : ''))),
                    React.createElement("div", { className: "flex flex-wrap justify-center items-center gap-2", "aria-label": "Dur\u00E9es rapides" }, [5, 10, 15, 20, 25].map(m => (React.createElement("button", { type: "button", key: m, onClick: () => {
                            setTimerRunning(false);
                            setTimerTotalMinutes(m);
                            setTimerSeconds(m * 60);
                        }, className: `min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-bold border ${timerTotalMinutes === m ? 'bg-amber-500 text-slate-950 border-amber-400' : 'bg-[#0b0304] text-slate-300 border-red-950'}` },
                        m,
                        " min")))))))),
        editingTeamNameModal && userRole === 'editor' && (React.createElement("div", { className: "fixed inset-0 bg-black/85 backdrop-blur-sm z-50 flex items-center justify-center p-3" },
            React.createElement("div", { className: "bg-[#150709] border border-amber-500/70 rounded-2xl max-w-sm w-full p-5 space-y-4 shadow-2xl" },
                React.createElement("div", { className: "flex justify-between items-center pb-2 border-b border-red-950" },
                    React.createElement("h3", { className: "font-bold text-white text-sm" }, "Modifier le Nom de l'\u00C9quipe"),
                    React.createElement("button", { onClick: () => setEditingTeamNameModal(null), className: "text-slate-400 hover:text-white" }, "\u2715")),
                React.createElement("div", null,
                    React.createElement("label", { className: "block text-xs font-semibold text-slate-400 uppercase mb-1.5" }, "Nouveau Nom"),
                    React.createElement("input", { type: "text", value: editTeamNameInput, onChange: (e) => setEditTeamNameInput(e.target.value), onKeyDown: (e) => e.key === 'Enter' && handleRenameTeam(), className: "w-full bg-[#0b0304] border border-red-900 rounded-xl px-3 py-2 text-sm text-white focus:outline-none focus:border-amber-500", autoFocus: true })),
                React.createElement("div", { className: "flex justify-end gap-2 pt-2" },
                    React.createElement("button", { onClick: () => setEditingTeamNameModal(null), className: "px-3 py-1.5 text-xs text-slate-400" }, "Annuler"),
                    React.createElement("button", { onClick: handleRenameTeam, className: "px-4 py-1.5 bg-gradient-to-r from-amber-500 to-amber-600 text-slate-950 font-bold rounded-xl text-xs" }, "Enregistrer"))))),
        movingMatchId && userRole === 'editor' && ReactDOM.createPortal((React.createElement("div", { className: "csv-v74-organizer fixed inset-0 bg-black/85 z-[9999] flex items-center justify-center p-3 sm:p-4" },
            React.createElement("div", { className: "bg-[#150709] border border-amber-500/60 rounded-2xl w-full max-w-lg p-4 sm:p-6 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto" },
                React.createElement("div", { className: "flex justify-between items-center gap-2" },
                    React.createElement("h3", { className: "font-black text-white text-lg" }, "\uD83D\uDCC5 D\u00E9placer un match"),
                    React.createElement("button", { type: "button", className: "text-slate-300 px-2 py-1", onClick: () => setMovingMatchId(null) }, "\u2715")),
                React.createElement("div", { className: "text-sm text-amber-200 font-bold" }, (() => { const m = matches.find(x => x.id === movingMatchId); return m ? `${getTeam(m.team1Id).name} - ${getTeam(m.team2Id).name}` : ''; })()),
                React.createElement("div", { className: "flex items-center justify-between gap-2 bg-[#0b0304] rounded-lg px-3 py-2" },
                    React.createElement("span", { className: "text-xs text-slate-300" }, "Match seul sur tous les terrains"),
                    React.createElement("input", { type: "checkbox", "aria-label": "Match seul sur tous les terrains", className: "w-5 h-5 accent-amber-500 cursor-pointer flex-shrink-0", checked: !!((_c = matches.find(m => m.id === movingMatchId)) === null || _c === void 0 ? void 0 : _c.exclusive), onChange: () => toggleMatchExclusive(movingMatchId) })),
                ((_d = matches.find(m => m.id === movingMatchId)) === null || _d === void 0 ? void 0 : _d.exclusive) && (React.createElement("p", { className: "text-xs text-emerald-300" }, "\u2713 Cr\u00E9neau exclusif activ\u00E9 : tous les autres terrains restent libres.")),
                exclusiveWarning && (React.createElement("div", { role: "alert", className: "text-xs text-amber-200 bg-amber-950/40 border border-amber-700/50 rounded-lg p-3 space-y-2" },
                    React.createElement("p", null, exclusiveWarning),
                    exclusiveSuggestion ? (React.createElement("button", { type: "button", onClick: applySuggestedExclusiveSlot, className: "w-full text-xs bg-amber-500 text-black font-bold rounded-lg px-3 py-2" },
                        "\uD83D\uDD12 D\u00E9placer ce match \u00E0 ",
                        exclusiveSuggestion.startTime,
                        "\u2013",
                        exclusiveSuggestion.endTime,
                        " et le r\u00E9server seul")) : (React.createElement("p", { className: "text-slate-300" }, "Choisis un autre horaire dans \u00AB Choisir horaire et terrain \u00BB.")),
                    React.createElement("p", { className: "text-slate-400" }, "Aucun autre match ni r\u00E9sultat ne sera modifi\u00E9."))),
                React.createElement("div", { className: "flex gap-2" },
                    React.createElement("button", { type: "button", className: `flex-1 px-3 py-2 rounded-lg text-xs font-bold ${moveMode === 'swap' ? 'bg-amber-500 text-black' : 'bg-[#2a1014] text-white'}`, onClick: () => setMoveMode('swap') }, "\u00C9changer 2 cr\u00E9neaux"),
                    React.createElement("button", { type: "button", className: `flex-1 px-3 py-2 rounded-lg text-xs font-bold ${moveMode === 'manual' ? 'bg-amber-500 text-black' : 'bg-[#2a1014] text-white'}`, onClick: () => setMoveMode('manual') }, "Choisir horaire et terrain")),
                moveMode === 'swap' ? (React.createElement("div", { className: "space-y-3" },
                    React.createElement("p", { className: "text-xs text-slate-300" }, "Choisis n'importe quel match du calendrier : les horaires et les terrains des deux rencontres seront \u00E9chang\u00E9s, sans modifier leurs scores."),
                    React.createElement("select", { value: moveTargetId, onChange: e => setMoveTargetId(e.target.value), className: "w-full bg-[#0b0304] border border-red-900 rounded-lg px-3 py-2 text-sm text-white" },
                        React.createElement("option", { value: "" }, "S\u00E9lectionner le cr\u00E9neau \u00E0 \u00E9changer\u2026"),
                        sortedSchedule().filter(m => m.id !== movingMatchId).map(m => (React.createElement("option", { key: m.id, value: m.id },
                            m.startTime,
                            " \u2022 ",
                            m.fieldName || 'Terrain',
                            " \u2022 ",
                            getTeam(m.team1Id).name,
                            " - ",
                            getTeam(m.team2Id).name)))),
                    React.createElement("button", { type: "button", disabled: !moveTargetId, onClick: () => swapMatchSlots(movingMatchId, moveTargetId), className: "w-full bg-amber-500 disabled:opacity-40 text-black font-bold rounded-lg px-4 py-2" }, "\u00C9changer les deux matchs"))) : (React.createElement("div", { className: "space-y-3" },
                    React.createElement("p", { className: "text-xs text-slate-300" }, "D\u00E9place le match sur un cr\u00E9neau libre. Les conflits de terrain ou d'\u00E9quipe seront refus\u00E9s."),
                    React.createElement("label", { className: "block text-xs font-bold text-slate-300" }, "Heure de d\u00E9but"),
                    React.createElement("input", { type: "time", value: moveStartTime, onChange: e => setMoveStartTime(e.target.value), className: "w-full bg-[#0b0304] border border-red-900 rounded-lg px-3 py-2 text-white" }),
                    React.createElement("label", { className: "block text-xs font-bold text-slate-300" }, "Terrain"),
                    React.createElement("select", { value: moveFieldId, onChange: e => setMoveFieldId(e.target.value), className: "w-full bg-[#0b0304] border border-red-900 rounded-lg px-3 py-2 text-white" }, fields.map(f => React.createElement("option", { key: f.id, value: f.id }, f.name))),
                    React.createElement("button", { type: "button", onClick: applyManualMatchSlot, className: "w-full bg-amber-500 text-black font-bold rounded-lg px-4 py-2" }, "Enregistrer le cr\u00E9neau"))),
                React.createElement("button", { type: "button", className: "w-full text-slate-400 text-xs py-2", onClick: () => setMovingMatchId(null) }, "Annuler")))), document.body),
        editingMatch && userRole === 'editor' && React.createElement(MatchDetailModal, { editingMatch: editingMatch, setEditingMatch: setEditingMatch, getTeam: getTeam, fields: fields, goalTeamId: goalTeamId, setGoalTeamId: setGoalTeamId, goalScorerName: goalScorerName, setGoalScorerName: setGoalScorerName, onSave: saveMatchDetails, onClose: () => setEditingMatch(null) })));
}
// Composant Tableau du Classement
function StandingsTable({ standings }) {
    if (!standings || standings.length === 0) {
        return React.createElement("div", { className: "text-center py-6 text-xs text-slate-500 italic" }, "Aucune donn\u00E9e disponible.");
    }
    return (React.createElement("div", { className: "overflow-x-auto" },
        React.createElement("table", { className: "csv-v74-pool-table w-full text-left text-xs", role: "table" },
            React.createElement("thead", null,
                React.createElement("tr", { className: "border-b border-red-950 text-slate-400 uppercase tracking-wider font-semibold" },
                    React.createElement("th", { scope: "col", className: "py-2 px-1 text-center w-6" }, "#"),
                    React.createElement("th", { scope: "col", className: "py-2 px-2" }, "Club"),
                    React.createElement("th", { scope: "col", className: "py-2 px-1 text-center font-bold text-amber-300" }, "PTS"),
                    React.createElement("th", { scope: "col", className: "py-2 px-1 text-center" }, "J"),
                    React.createElement("th", { scope: "col", className: "py-2 px-1 text-center" }, "G"),
                    React.createElement("th", { scope: "col", className: "py-2 px-1 text-center" }, "N"),
                    React.createElement("th", { scope: "col", className: "py-2 px-1 text-center" }, "P"),
                    React.createElement("th", { scope: "col", className: "py-2 px-1 text-center" }, "BP"),
                    React.createElement("th", { scope: "col", className: "py-2 px-1 text-center" }, "BC"),
                    React.createElement("th", { scope: "col", className: "py-2 px-1 text-center" }, "+/-"))),
            React.createElement("tbody", { className: "divide-y divide-red-950/60 font-medium" }, standings.map((r, idx) => (React.createElement("tr", { key: r.team.id, className: idx < 2 ? 'bg-amber-500/5' : '' },
                React.createElement("td", { className: "py-2.5 px-1 text-center font-bold" },
                    React.createElement("span", { className: `inline-flex items-center justify-center w-5 h-5 rounded ${idx === 0 ? 'bg-amber-400 text-slate-950 font-black' : idx === 1 ? 'bg-red-900 text-amber-200' : 'text-slate-500'}` }, idx + 1)),
                React.createElement("td", { className: "py-2.5 px-2" },
                    React.createElement("div", { className: "flex items-center gap-2" },
                        React.createElement("span", { className: "w-2.5 h-2.5 rounded-full flex-shrink-0", style: { backgroundColor: r.team.color } }),
                        React.createElement("span", { className: "csv-v74-pool-club font-bold text-white" }, r.team.name))),
                React.createElement("td", { className: "py-2.5 px-1 text-center font-black text-amber-300 bg-amber-500/10" }, r.points),
                React.createElement("td", { className: "py-2.5 px-1 text-center text-slate-300" }, r.played),
                React.createElement("td", { className: "py-2.5 px-1 text-center text-slate-300" }, r.won),
                React.createElement("td", { className: "py-2.5 px-1 text-center text-slate-300" }, r.drawn),
                React.createElement("td", { className: "py-2.5 px-1 text-center text-slate-300" }, r.lost),
                React.createElement("td", { className: "py-2.5 px-1 text-center text-slate-400" }, r.gf),
                React.createElement("td", { className: "py-2.5 px-1 text-center text-slate-400" }, r.ga),
                React.createElement("td", { className: `py-2.5 px-1 text-center font-bold ${r.gd > 0 ? 'text-amber-400' : r.gd < 0 ? 'text-rose-400' : 'text-slate-400'}` }, r.gd > 0 ? `+${r.gd}` : r.gd))))))));
}
ReactDOM.render(React.createElement(MultiTournamentShell, null), document.getElementById('root'));
