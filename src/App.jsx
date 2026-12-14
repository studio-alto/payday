import { lazy, Suspense, useEffect, useState } from 'react';
import { useLocalData } from './lib/storage';
import { setExchangeRates } from './lib/format';
import { fetchLiveExchangeRates } from './lib/exchangeRates';
import { todayISO } from './lib/dates';
import { computeMonthlyRecap, monthKey, previousMonth } from './lib/monthlyRecap';
import { ensureRecurringIncomes } from './lib/recurringIncome';
import { syncPush } from './lib/push';
import Splash from './components/Splash';
import Welcome from './components/Welcome';
import AppLock from './components/AppLock';
import BottomNav from './components/BottomNav';
import Sidebar from './components/Sidebar';
import UpdateToast from './components/UpdateToast';
import ScreenLoader from './components/ScreenLoader';
import MonthlyRecap from './components/MonthlyRecap';
// Dashboard loads eagerly since it's the very first screen shown; every other
// screen is only fetched the moment the person actually navigates to it, so the
// initial bundle doesn't carry code (charts, forms, the debt simulator) for
// screens they might never open in a given session.
import Dashboard from './screens/Dashboard';
const Registrar = lazy(() => import('./screens/Registrar'));
const Metas = lazy(() => import('./screens/Metas'));
const MetaDetalle = lazy(() => import('./screens/MetaDetalle'));
const Deudas = lazy(() => import('./screens/Deudas'));
const DeudaDetalle = lazy(() => import('./screens/DeudaDetalle'));
const Ingresos = lazy(() => import('./screens/Ingresos'));
const Ajustes = lazy(() => import('./screens/Ajustes'));
const RestaurarDatos = lazy(() => import('./screens/RestaurarDatos'));

// Desktop content width per screen (see .w-narrow / .w-medium in index.css).
const NARROW_TABS = ['registrar', 'config', 'restaurar', 'meta-detalle'];
const MEDIUM_TABS = ['deuda-detalle'];

export default function App() {
  const [data, setData] = useLocalData();
  // Restores the tab after a screen that reloads the whole app (see
  // payday_return_tab in components/BackupReminder.jsx) — otherwise it would
  // land back on Inicio.
  const [activeTab, setActiveTab] = useState(() => {
    const pending = sessionStorage.getItem('payday_return_tab');
    if (pending) sessionStorage.removeItem('payday_return_tab');
    return pending || 'dashboard';
  });
  const [editingIncome, setEditingIncome] = useState(null);
  const [viewingDebtId, setViewingDebtId] = useState(null);
  const [viewingGoalId, setViewingGoalId] = useState(null);
  const [splashFading, setSplashFading] = useState(false);
  const [showSplash, setShowSplash] = useState(true);
  const [installPrompt, setInstallPrompt] = useState(null);
  const [isInstalled, setIsInstalled] = useState(() => window.matchMedia('(display-mode: standalone)').matches);
  const [locked, setLocked] = useState(() => !!data.user.appLockPin);
  const [monthlyRecap, setMonthlyRecap] = useState(null);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [activeTab]);

  // Re-lock the moment the app is hidden (tab switched, phone backgrounded), so the
  // lock screen is the first thing shown again — not a flash of the real data.
  useEffect(() => {
    if (!data.user.appLockPin) return;
    const onVisibility = () => {
      if (document.hidden) setLocked(true);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [data.user.appLockPin]);

  // Plain navigation always resets to "create"/list mode; only startEditIncome and
  // viewDebtDetail open a screen pre-loaded with something specific.
  const navigate = (tab) => {
    setEditingIncome(null);
    setViewingDebtId(null);
    setViewingGoalId(null);
    setActiveTab(tab);
  };
  const startEditIncome = (income) => {
    setEditingIncome(income);
    setActiveTab('registrar');
  };
  const viewDebtDetail = (cardId) => {
    setViewingDebtId(cardId);
    setActiveTab('deuda-detalle');
  };
  const viewGoalDetail = (goalId) => {
    setViewingGoalId(goalId);
    setActiveTab('meta-detalle');
  };

  useEffect(() => {
    const fadeTimer = setTimeout(() => setSplashFading(true), 1600);
    const hideTimer = setTimeout(() => setShowSplash(false), 2200);
    return () => {
      clearTimeout(fadeTimer);
      clearTimeout(hideTimer);
    };
  }, []);

  useEffect(() => {
    const onBeforeInstall = (e) => {
      e.preventDefault();
      setInstallPrompt(e);
    };
    const onInstalled = () => {
      setIsInstalled(true);
      setInstallPrompt(null);
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  // Refreshes USD/EUR rates once per day, automatically, on whatever screen the
  // person opens the app to — no manual entry needed. Silently keeps the last known
  // rate if offline or the API is unreachable; Ajustes exposes a manual retry too.
  useEffect(() => {
    if (data.user.ratesUpdatedAt === todayISO()) return;
    let cancelled = false;
    fetchLiveExchangeRates()
      .then((rates) => {
        if (cancelled) return;
        setData((s) => ({ ...s, user: { ...s.user, ...rates, ratesUpdatedAt: todayISO() } }));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Once per app session, notices a new calendar month started since the person's
  // last visit and surfaces a recap of the month that just ended. Runs once at true
  // mount for a returning user, and again the moment onboarding finishes for a new
  // one — either way it only ever shows the month immediately before "now", never a
  // backlog of skipped months.
  useEffect(() => {
    if (!data.user.onboarded) return;
    const now = new Date();
    const currentKey = monthKey(now.getFullYear(), now.getMonth());
    if (data.user.lastRecapMonth && data.user.lastRecapMonth !== currentKey) {
      const prev = previousMonth(now.getFullYear(), now.getMonth());
      const recap = computeMonthlyRecap(data, prev.year, prev.month);
      if (recap.hasActivity) setMonthlyRecap(recap);
    }
    if (data.user.lastRecapMonth !== currentKey) {
      setData((s) => ({ ...s, user: { ...s.user, lastRecapMonth: currentKey } }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.user.onboarded]);

  // Makes sure every sueldo fijo (Ajustes → Finanzas) has a pending income for its
  // current pay cycle — see lib/recurringIncome.js. Re-runs whenever the list of
  // sueldos fijos itself changes (adding/editing/deleting one in Ajustes), and once
  // on mount; ensureRecurringIncomes returns the same `data` reference when there's
  // nothing to add, so this never loops or re-renders needlessly.
  useEffect(() => {
    setData((s) => ensureRecurringIncomes(s));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.sueldosFijos]);

  // Keeps the push reminders matching what's in the app (no-op unless they're on).
  // Waits a moment so a burst of edits becomes a single sync.
  useEffect(() => {
    const timer = setTimeout(() => syncPush(data).catch(() => {}), 2000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.incomes, data.expenses, data.cards, data.user.currency]);

  const finishOnboarding = () => {
    setData((s) => ({ ...s, user: { ...s.user, onboarded: true } }));
  };

  const requestInstall = async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    await installPrompt.userChoice;
    setInstallPrompt(null);
  };

  // Set synchronously during render (not in an effect) so every screen's fmt() call
  // in this same pass already sees the current rate — no stale-then-refresh flicker.
  setExchangeRates({ USD: data.user.usdRate || 4000, EUR: data.user.eurRate || 4500 });

  return (
    <div
      data-theme={data.user.theme}
      className={`app-root ${NARROW_TABS.includes(activeTab) ? 'w-narrow' : MEDIUM_TABS.includes(activeTab) ? 'w-medium' : ''}`}
      style={{
        width: '100%',
        minHeight: '100vh',
        background: 'var(--page-bg)',
        display: 'flex',
        justifyContent: 'center',
      }}
    >
      {showSplash && <Splash fading={splashFading} />}
      {!showSplash && !data.user.onboarded && <Welcome onFinish={finishOnboarding} />}
      {locked && data.user.appLockPin && <AppLock pinHash={data.user.appLockPin} onUnlock={() => setLocked(false)} />}
      {!locked && monthlyRecap && (
        <MonthlyRecap recap={monthlyRecap} currency={data.user.currency} onClose={() => setMonthlyRecap(null)} />
      )}
      <UpdateToast />

      <div className="app-scroll" style={{ width: '100%', maxWidth: 640, padding: '0 20px var(--nav-clearance) 20px', display: 'flex', flexDirection: 'column', gap: 14 }}>
        <Suspense fallback={<ScreenLoader />}>
          {activeTab === 'dashboard' && <Dashboard data={data} setData={setData} onNavigate={navigate} />}
          {activeTab === 'registrar' && (
            <Registrar data={data} setData={setData} onNavigate={navigate} editingIncome={editingIncome} onDoneEditing={() => setEditingIncome(null)} />
          )}
          {activeTab === 'metas' && <Metas data={data} setData={setData} onViewDetail={viewGoalDetail} onEditIncome={startEditIncome} />}
          {activeTab === 'meta-detalle' && (
            <MetaDetalle data={data} setData={setData} goalId={viewingGoalId} onNavigate={navigate} onEditIncome={startEditIncome} />
          )}
          {activeTab === 'tarjetas' && <Deudas data={data} setData={setData} onViewDetail={viewDebtDetail} onEditIncome={startEditIncome} />}
          {activeTab === 'deuda-detalle' && (
            <DeudaDetalle data={data} setData={setData} cardId={viewingDebtId} onNavigate={navigate} onEditIncome={startEditIncome} />
          )}
          {activeTab === 'ingresos' && <Ingresos data={data} setData={setData} onNavigate={navigate} onEdit={startEditIncome} />}
          {activeTab === 'config' && (
            <Ajustes data={data} setData={setData} canInstall={!!installPrompt} isInstalled={isInstalled} onInstall={requestInstall} onNavigate={navigate} />
          )}
          {activeTab === 'restaurar' && <RestaurarDatos data={data} setData={setData} onNavigate={navigate} />}
        </Suspense>
      </div>

      <Sidebar activeTab={activeTab} onChange={navigate} />
      <BottomNav activeTab={activeTab} onChange={navigate} />
    </div>
  );
}
