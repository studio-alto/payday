import { useState } from 'react';
import { fmt } from '../lib/format';
import { round2 } from '../lib/money';
import { DAY_TYPES, todayISO } from '../lib/dates';
import { uid } from '../lib/id';
import { cardStyle, labelStyle, fieldLabelStyle, textInputStyle, primaryButtonStyle, secondaryButtonStyle } from '../lib/styles';
import MoneyInput from '../components/MoneyInput';
import DateField from '../components/DateField';
import FixedHeader from '../components/FixedHeader';
import PaymentMethodChips from '../components/PaymentMethodChips';
import { normalizeMethod } from '../lib/paymentMethods';
import { METHODS, computeDebtWaterfall, computeManualDebtAllocation, reverseIncomeEffects, applyIncomeEffects } from '../lib/debt';
import { referenceIncome, effectiveIncomeMode } from '../lib/incomeStats';

const AHORRO_PCTS = [0, 0.1, 0.2, 0.3, 0.4, 0.5];
const TARJETA_PCTS = [0, 0.1, 0.15, 0.2, 0.3, 0.4];
const AMOUNT_PRESETS = [10000, 20000, 50000, 100000, 150000];

function emptyForm(suggestedAmount, goals, incomeMode, lastMetodo = '') {
  const defaultGoal = goals.find((g) => g.current < g.target) || goals[0];
  return {
    name: '',
    amount: suggestedAmount > 0 ? String(suggestedAmount) : '',
    date: todayISO(),
    type: incomeMode === 'fijo' ? 'mensual' : 'normal',
    note: '',
    ahorroMonto: '',
    tarjetaMonto: '',
    tarjetaCardId: '',
    goalId: defaultGoal ? defaultGoal.id : '',
    esFuturo: false,
    metodo: normalizeMethod(lastMetodo),
  };
}

function formFromIncome(income) {
  return {
    name: income.name || '',
    amount: String(income.amount),
    date: income.date,
    type: income.type,
    note: income.note || '',
    ahorroMonto: income.distribution.ahorro ? String(income.distribution.ahorro) : '',
    tarjetaMonto: income.distribution.tarjeta ? String(income.distribution.tarjeta) : '',
    tarjetaCardId: income.distribution.tarjetaCardId || '',
    goalId: income.distribution.goalId || '',
    esFuturo: income.estado === 'proyectado',
    metodo: normalizeMethod(income.metodo),
  };
}

export default function Registrar({ data, setData, onNavigate, editingIncome, onDoneEditing }) {
  const isEditing = !!editingIncome;
  // Automatically "fijo" once a sueldo fijo recurrente is configured (Ajustes →
  // Finanzas) — see lib/incomeStats.js. The manual toggle below only matters for
  // someone who hasn't set one up.
  const incomeMode = effectiveIncomeMode(data);
  // A new income can only be earmarked for a goal still in use — an archived one
  // (see Metas.jsx) stays out of the default pick and the picker below.
  const activeGoals = data.goals.filter((g) => !g.archived);
  const [step, setStep] = useState(1);
  const reference = referenceIncome(data.incomes, incomeMode, data.sueldosFijos);
  // A fixed salary is a known amount, so it comes filled in. A variable income's average is
  // only a guess: offered as a button, never written into the field on its own.
  const averageSuggestion = !isEditing && incomeMode !== 'fijo' ? Math.round(reference) : 0;
  const [form, setForm] = useState(() =>
    isEditing
      ? formFromIncome(editingIncome)
      : emptyForm(incomeMode === 'fijo' ? reference : 0, activeGoals, incomeMode, data.user.lastMetodoIngreso),
  );
  const [ahorroPctText, setAhorroPctText] = useState('');
  const [tarjetaPctText, setTarjetaPctText] = useState('');

  const today = todayISO();
  const { currency } = data.user;

  const nameFrequency = {};
  data.incomes.forEach((i) => {
    const n = i.name.trim();
    if (n) nameFrequency[n] = (nameFrequency[n] || 0) + 1;
  });
  const existingNames = Object.keys(nameFrequency)
    .sort((a, b) => nameFrequency[b] - nameFrequency[a])
    .slice(0, 8);

  const regAmount = Number(form.amount) || 0;
  const ahorroMonto = Number(form.ahorroMonto) || 0;
  const tarjetaMonto = Number(form.tarjetaMonto) || 0;
  // A percentage button stays marked while the amount in its field is still that share.
  const isPicked = (monto, share) => monto !== '' && Number(monto) === round2(share);
  const overAllocated = ahorroMonto + tarjetaMonto > regAmount;
  // Deudas' percentage presets/input work off what's actually left after ahorro,
  // not the full income — otherwise a "valid-looking" 40% of the total can quietly
  // exceed what's still available once ahorro already took its share.
  const disponibleParaDeudas = round2(Math.max(0, regAmount - ahorroMonto));
  const debtMethod = data.user.debtMethod || 'bola_nieve';
  // Cards a person can actually pick to send this abono to by hand, instead of letting
  // bola de nieve/avalancha decide — same active-with-balance scope CardsTab uses.
  const payableCards = data.cards.filter((c) => !c.archived && c.balance > 0);
  const debtWaterfall = form.tarjetaCardId
    ? computeManualDebtAllocation(data.cards, form.tarjetaCardId, tarjetaMonto)
    : computeDebtWaterfall(data.cards, debtMethod, tarjetaMonto);
  // Whatever doesn't fit any debt (debtWaterfall.leftover) never reaches a card balance —
  // it has to stay part of "disponible", not get subtracted as if it were paid toward
  // debt, or that amount would silently vanish from every total in the app.
  const tarjetaAplicado = form.esFuturo ? tarjetaMonto : round2(tarjetaMonto - debtWaterfall.leftover);
  const budgetNecesidades = data.user.budgetNecesidades ?? 50;
  const budgetDeseos = data.user.budgetDeseos ?? 30;
  const budgetAhorro = data.user.budgetAhorro ?? 20;

  // Was only changeable from deep inside Ajustes, so most people never saw the
  // choice at all and just got the "variable" default — asking here, once, the
  // first time someone tries to register an income, means the estimates/averages
  // are right from day one instead of quietly wrong for a fixed-salary earner.
  const chooseIncomeMode = (mode) => {
    setData((s) => ({ ...s, user: { ...s.user, incomeMode: mode } }));
    setForm((f) => ({ ...f, type: mode === 'fijo' ? 'mensual' : 'normal' }));
  };

  const setField = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));
  // Picking the date and toggling "Es un ingreso futuro" both work regardless of
  // order: a date after today can't be a confirmed income, so choosing one here
  // flips the toggle on automatically instead of silently refusing the date (which
  // used to require toggling first, with no indication of why the date "didn't save").
  const setDate = (e) => {
    const value = e.target.value;
    setForm((f) => ({ ...f, date: value, esFuturo: value > today ? true : f.esFuturo }));
  };
  const toggleEsFuturo = () => setForm((f) => ({ ...f, esFuturo: !f.esFuturo, date: f.esFuturo ? (f.date > today ? today : f.date) : f.date }));
  const setType = (key) => setForm((f) => ({ ...f, type: key }));
  const setAmountPreset = (amt) => setForm((f) => ({ ...f, amount: String(amt) }));
  const addZeros = () => setForm((f) => (f.amount ? { ...f, amount: String(round2(Number(f.amount) * 1000)) } : f));
  const setAhorroPct = (pct) => {
    setAhorroPctText('');
    setForm((f) => ({ ...f, ahorroMonto: String(round2(regAmount * pct)) }));
  };
  const setTarjetaPct = (pct) => {
    setTarjetaPctText('');
    setForm((f) => ({ ...f, tarjetaMonto: String(round2(disponibleParaDeudas * pct)) }));
  };
  const setAhorroMontoManual = (e) => {
    setAhorroPctText('');
    setForm((f) => ({ ...f, ahorroMonto: e.target.value }));
  };
  const setTarjetaMontoManual = (e) => {
    setTarjetaPctText('');
    setForm((f) => ({ ...f, tarjetaMonto: e.target.value }));
  };
  const setAhorroPctManual = (e) => {
    const digits = e.target.value.replace(/\D/g, '').slice(0, 3);
    const pct = Math.min(100, Number(digits) || 0);
    setAhorroPctText(digits);
    setForm((f) => ({ ...f, ahorroMonto: String(round2(regAmount * (pct / 100))) }));
  };
  const setTarjetaPctManual = (e) => {
    const digits = e.target.value.replace(/\D/g, '').slice(0, 3);
    const pct = Math.min(100, Number(digits) || 0);
    setTarjetaPctText(digits);
    setForm((f) => ({ ...f, tarjetaMonto: String(round2(disponibleParaDeudas * (pct / 100))) }));
  };

  const setTarjetaCardId = (cardId) => setForm((f) => ({ ...f, tarjetaCardId: cardId }));

  const goStep2 = () => {
    if (regAmount > 0) setStep(2);
  };
  const goStep4 = () => {
    if (!overAllocated) setStep(4);
  };

  const handleSave = () => {
    setData((s) => {
      let goals = s.goals;
      let cards = s.cards;

      // A still-projected income never had its ahorro/debt effects applied in the first
      // place (see below), so there's nothing to reverse — doing it anyway would
      // subtract a phantom amount from whatever goal it's linked to.
      if (isEditing && editingIncome.estado !== 'proyectado') {
        const reversed = reverseIncomeEffects(editingIncome, goals, cards);
        goals = reversed.goals;
        cards = reversed.cards;
      }

      const baseEntry = {
        id: isEditing ? editingIncome.id : uid(),
        name: form.name,
        amount: regAmount,
        date: form.date,
        type: form.type,
        note: form.note,
        estado: form.esFuturo ? 'proyectado' : 'confirmado',
        metodo: form.metodo,
        distribution: { ahorro: ahorroMonto, tarjeta: tarjetaMonto, tarjetaCardId: form.tarjetaCardId || null, goalId: form.goalId || null },
        // Keeps this income tied to whichever sueldo fijo generated it (see
        // lib/recurringIncome.js) — dropping it here would make the next app load
        // think this cycle was never covered and generate a duplicate.
        ...(isEditing && editingIncome.recurringId ? { recurringId: editingIncome.recurringId } : {}),
      };

      // Money not yet received shouldn't move into goals/debts yet — that happens once
      // the income is edited and confirmed as received.
      const applied = form.esFuturo
        ? { goals, cards, debtAllocations: [] }
        : applyIncomeEffects(baseEntry, goals, cards, s.user.debtMethod || 'bola_nieve');
      // Only what actually landed on a card counts as "tarjeta" from here on — any part
      // that didn't fit any debt stays disponible instead of disappearing from every
      // total (Dashboard, recap, Excel) that reads distribution.tarjeta.
      const tarjetaAplicado = form.esFuturo ? tarjetaMonto : round2(applied.debtAllocations.reduce((a, x) => a + x.amount, 0));
      const entry = { ...baseEntry, distribution: { ...baseEntry.distribution, tarjeta: tarjetaAplicado, debtAllocations: applied.debtAllocations } };

      return {
        ...s,
        // A new income remembers its method as the next one's default; editing an old
        // one shouldn't rewrite that habit.
        user: !isEditing && form.metodo ? { ...s.user, lastMetodoIngreso: form.metodo } : s.user,
        incomes: isEditing ? s.incomes.map((i) => (i.id === entry.id ? entry : i)) : [...s.incomes, entry],
        goals: applied.goals,
        cards: applied.cards,
      };
    });
    onDoneEditing?.();
    onNavigate('dashboard');
  };

  // Gated on "no incomes yet" too, not just "incomeMode unset" — otherwise
  // everyone who was already using the app under the old implicit "variable"
  // default would suddenly get interrupted by this the next time they registered
  // one, instead of only truly first-time people ever seeing it. Also skipped once
  // a sueldo fijo recurrente exists — that already answers the question.
  if (!isEditing && !data.user.incomeMode && data.incomes.length === 0 && (data.sueldosFijos || []).length === 0) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16, paddingTop: 'var(--header-h, 110px)' }}>
        <FixedHeader>
          <div style={{ fontWeight: 800, fontSize: 26, color: 'var(--text)', letterSpacing: '-0.02em' }}>Registrar</div>
        </FixedHeader>
        <div style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ fontWeight: 800, fontSize: 18, color: 'var(--text)' }}>¿Cómo es tu ingreso?</div>
          <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
            Así calculamos bien tus promedios y proyecciones desde el primer día. Lo puedes cambiar después en Ajustes.
          </div>
          <button
            type="button"
            onClick={() => chooseIncomeMode('variable')}
            style={{ textAlign: 'left', padding: 16, borderRadius: 16, background: 'var(--input-bg)', border: 'none', cursor: 'pointer' }}
          >
            <div style={{ fontWeight: 700, fontSize: 15, color: 'var(--text)' }}>Variable (día a día)</div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
              Para pagos que varían: turnos, domingos, festivos, etc.
            </div>
          </button>
          <button
            type="button"
            onClick={() => chooseIncomeMode('fijo')}
            style={{ textAlign: 'left', padding: 16, borderRadius: 16, background: 'var(--input-bg)', border: 'none', cursor: 'pointer' }}
          >
            <div style={{ fontWeight: 700, fontSize: 15, color: 'var(--text)' }}>Fijo (mensual)</div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
              Para cuando recibes un sueldo fijo una vez al mes, en vez de ingresos variables día a día.
            </div>
          </button>
        </div>
      </div>
    );
  }

  const stepDots = [1, 2, 3, 4].map((n) => ({ n, active: n <= step }));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, paddingTop: 'var(--header-h, 110px)' }}>
      <FixedHeader>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ fontWeight: 800, fontSize: 26, color: 'var(--text)', letterSpacing: '-0.02em' }}>
            {isEditing ? 'Editar ingreso' : 'Registrar'}
          </div>

          <div style={{ display: 'flex', gap: 6 }}>
            {stepDots.map((sd) => (
              <div key={sd.n} style={{ flex: 1, height: 4, borderRadius: 4, background: sd.active ? 'var(--text)' : 'var(--divider)' }} />
            ))}
          </div>
          <div style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 700 }}>PASO {step} DE 4</div>
        </div>
      </FixedHeader>

      {step === 1 && (
        <div style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ fontWeight: 800, fontSize: 16, color: 'var(--text)' }}>
            {incomeMode === 'fijo' ? '¿Cuál es tu ingreso este mes?' : '¿Cuánto ganaste?'}
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'stretch' }}>
            <div style={{ flex: 1 }}>
              <MoneyInput value={form.amount} onChange={setField('amount')} placeholder="0" style={textInputStyle(true)} />
            </div>
            <button
              type="button"
              onClick={addZeros}
              disabled={!form.amount}
              style={{
                padding: '0 16px',
                borderRadius: 16,
                background: 'var(--input-bg)',
                color: 'var(--text)',
                fontWeight: 800,
                fontSize: 16,
                cursor: form.amount ? 'pointer' : 'default',
                opacity: form.amount ? 1 : 0.4,
                border: 'none',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              +000
            </button>
          </div>
          {averageSuggestion > 0 && !form.amount && (
            <button
              type="button"
              onClick={() => setAmountPreset(averageSuggestion)}
              style={{ alignSelf: 'flex-start', padding: '10px 14px', borderRadius: 20, background: 'var(--input-bg)', color: 'var(--text)', fontWeight: 700, fontSize: 13, border: 'none', cursor: 'pointer' }}
            >
              Usar tu promedio: {fmt(averageSuggestion, currency)}
            </button>
          )}
          {regAmount > 0 && (
            <div style={{ background: 'var(--input-bg)', borderRadius: 14, padding: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-secondary)', letterSpacing: '0.03em' }}>
                SUGERENCIA DE PRESUPUESTO ({budgetNecesidades}/{budgetDeseos}/{budgetAhorro})
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                <span style={{ color: 'var(--text-secondary)' }}>Necesidades (gastos fijos)</span>
                <span style={{ fontWeight: 700, color: 'var(--text)' }}>{fmt(regAmount * (budgetNecesidades / 100), currency)}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                <span style={{ color: 'var(--text-secondary)' }}>Deseos</span>
                <span style={{ fontWeight: 700, color: 'var(--text)' }}>{fmt(regAmount * (budgetDeseos / 100), currency)}</span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                <span style={{ color: 'var(--text-secondary)' }}>Ahorro + deudas</span>
                <span style={{ fontWeight: 700, color: 'var(--text)' }}>{fmt(regAmount * (budgetAhorro / 100), currency)}</span>
              </div>
            </div>
          )}
          {incomeMode !== 'fijo' && (
            <div>
              <div style={fieldLabelStyle}>MONTOS RÁPIDOS</div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {AMOUNT_PRESETS.map((amt) => (
                  <button
                    key={amt}
                    type="button"
                    onClick={() => setAmountPreset(amt)}
                    style={{
                      padding: '9px 14px',
                      borderRadius: 20,
                      fontSize: 13,
                      fontWeight: 700,
                      cursor: 'pointer',
                      background: form.amount === String(amt) ? 'var(--text)' : 'var(--input-bg)',
                      color: form.amount === String(amt) ? 'var(--page-bg)' : 'var(--text)',
                      border: 'none',
                    }}
                  >
                    {fmt(amt, currency)}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div>
            <div style={fieldLabelStyle}>NOMBRE DEL INGRESO</div>
            <input
              type="text"
              value={form.name}
              onChange={setField('name')}
              placeholder={incomeMode === 'fijo' ? 'Ej: Salario de agosto' : 'Ej: Turno restaurante, Domingo obra'}
              style={textInputStyle()}
            />
            {existingNames.length > 0 && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                {existingNames.map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setForm((f) => ({ ...f, name: n }))}
                    style={{
                      padding: '7px 12px',
                      borderRadius: 16,
                      fontSize: 12,
                      fontWeight: 700,
                      cursor: 'pointer',
                      background: form.name === n ? 'var(--text)' : 'var(--input-bg)',
                      color: form.name === n ? 'var(--page-bg)' : 'var(--text-secondary)',
                      border: 'none',
                    }}
                  >
                    {n}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div>
            <div style={fieldLabelStyle}>FECHA</div>
            <DateField value={form.date} onChange={setDate} style={textInputStyle()} />
          </div>
          <button
            type="button"
            onClick={toggleEsFuturo}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: 12,
              borderRadius: 14,
              background: 'var(--input-bg)',
              border: 'none',
              cursor: 'pointer',
              textAlign: 'left',
            }}
          >
            <div>
              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)' }}>Es un ingreso futuro</div>
              <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>Aún no lo he recibido, quiero dejarlo planeado</div>
            </div>
            <div
              style={{
                width: 40,
                height: 24,
                borderRadius: 20,
                background: form.esFuturo ? 'var(--future)' : '#D5D5D5',
                position: 'relative',
                flexShrink: 0,
              }}
            >
              <div
                style={{
                  width: 18,
                  height: 18,
                  borderRadius: '50%',
                  background: 'white',
                  position: 'absolute',
                  top: 3,
                  left: form.esFuturo ? 19 : 3,
                  transition: 'left 0.2s ease',
                }}
              />
            </div>
          </button>
          <PaymentMethodChips value={form.metodo} onChange={(metodo) => setForm((f) => ({ ...f, metodo }))} />
          {incomeMode !== 'fijo' && (
            <div>
              <div style={fieldLabelStyle}>TIPO DE DÍA</div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {DAY_TYPES.filter((dt) => dt.key !== 'mensual').map((dt) => {
                  const active = form.type === dt.key;
                  return (
                    <button
                      key={dt.key}
                      type="button"
                      onClick={() => setType(dt.key)}
                      style={{
                        padding: '9px 14px',
                        borderRadius: 20,
                        fontSize: 13,
                        fontWeight: 700,
                        cursor: 'pointer',
                        background: active ? 'var(--text)' : 'var(--input-bg)',
                        color: active ? 'var(--page-bg)' : 'var(--text)',
                        border: 'none',
                      }}
                    >
                      {dt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          <div>
            <div style={fieldLabelStyle}>NOTA (OPCIONAL)</div>
            <textarea
              value={form.note}
              onChange={setField('note')}
              placeholder="¿Qué hiciste?"
              rows={2}
              style={{ ...textInputStyle(), resize: 'none' }}
            />
          </div>
          <button type="button" onClick={goStep2} disabled={regAmount <= 0} style={primaryButtonStyle(regAmount <= 0)}>
            Continuar
          </button>
        </div>
      )}

      {step === 2 && (
        <div style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ fontWeight: 800, fontSize: 16, color: 'var(--text)' }}>¿Cuánto al ahorro?</div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>De {fmt(regAmount, currency)} ganados</div>
          {form.esFuturo && (
            <div style={{ fontSize: 12, color: 'var(--future-text)', background: 'var(--future-soft-bg)', padding: 10, borderRadius: 12 }}>
              Como es un ingreso futuro, esta distribución quedará planeada pero no se aplicará a tus metas hasta que confirmes que ya lo recibiste.
            </div>
          )}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {AHORRO_PCTS.map((pct) => (
              <button
                key={pct}
                type="button"
                onClick={() => setAhorroPct(pct)}
                aria-pressed={isPicked(form.ahorroMonto, regAmount * pct)}
                style={{
                  padding: '9px 14px',
                  borderRadius: 20,
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: 'pointer',
                  background: isPicked(form.ahorroMonto, regAmount * pct) ? 'var(--text)' : 'var(--input-bg)',
                  color: isPicked(form.ahorroMonto, regAmount * pct) ? 'var(--card-bg)' : 'var(--text)',
                  border: 'none',
                }}
              >
                {Math.round(pct * 100)}%
              </button>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <div style={{ flex: 1 }}>
              <input
                type="text"
                inputMode="numeric"
                value={ahorroPctText}
                onChange={setAhorroPctManual}
                placeholder="Otro %"
                style={textInputStyle()}
              />
            </div>
            <div style={{ flex: 1 }}>
              <MoneyInput
                value={form.ahorroMonto}
                onChange={setAhorroMontoManual}
                placeholder="Monto ($)"
                style={textInputStyle()}
              />
            </div>
          </div>
          <div style={{ fontSize: 13, color: 'var(--accent-text)', fontWeight: 700 }}>Ahorro: {fmt(ahorroMonto, currency)}</div>
          {activeGoals.length > 0 && ahorroMonto > 0 && (
            <div>
              <div style={fieldLabelStyle}>¿A QUÉ META VA ESTE AHORRO?</div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {activeGoals.map((g) => {
                  const active = form.goalId === g.id;
                  return (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => setForm((f) => ({ ...f, goalId: g.id }))}
                      style={{
                        padding: '9px 14px',
                        borderRadius: 20,
                        fontSize: 13,
                        fontWeight: 700,
                        cursor: 'pointer',
                        background: active ? 'var(--text)' : 'var(--input-bg)',
                        color: active ? 'var(--page-bg)' : 'var(--text)',
                        border: 'none',
                      }}
                    >
                      {g.name}
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => setForm((f) => ({ ...f, goalId: '' }))}
                  style={{
                    padding: '9px 14px',
                    borderRadius: 20,
                    fontSize: 13,
                    fontWeight: 700,
                    cursor: 'pointer',
                    background: !form.goalId ? 'var(--text)' : 'var(--input-bg)',
                    color: !form.goalId ? 'var(--page-bg)' : 'var(--text)',
                    border: 'none',
                  }}
                >
                  Sin meta
                </button>
              </div>
            </div>
          )}
          <div style={{ display: 'flex', gap: 10 }}>
            <button type="button" onClick={() => setStep(1)} style={{ ...secondaryButtonStyle, flex: 1 }}>
              Atrás
            </button>
            <button type="button" onClick={() => setStep(3)} style={{ ...primaryButtonStyle(), flex: 2 }}>
              Continuar
            </button>
          </div>
        </div>
      )}

      {step === 3 && (
        <div style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ fontWeight: 800, fontSize: 16, color: 'var(--text)' }}>¿Cuánto a deudas?</div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Te quedan {fmt(disponibleParaDeudas, currency)} disponibles</div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {TARJETA_PCTS.map((pct) => (
              <button
                key={pct}
                type="button"
                onClick={() => setTarjetaPct(pct)}
                aria-pressed={isPicked(form.tarjetaMonto, disponibleParaDeudas * pct)}
                style={{
                  padding: '9px 14px',
                  borderRadius: 20,
                  fontSize: 13,
                  fontWeight: 700,
                  cursor: 'pointer',
                  background: isPicked(form.tarjetaMonto, disponibleParaDeudas * pct) ? 'var(--text)' : 'var(--input-bg)',
                  color: isPicked(form.tarjetaMonto, disponibleParaDeudas * pct) ? 'var(--card-bg)' : 'var(--text)',
                  border: 'none',
                }}
              >
                {Math.round(pct * 100)}%
              </button>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <div style={{ flex: 1 }}>
              <input
                type="text"
                inputMode="numeric"
                value={tarjetaPctText}
                onChange={setTarjetaPctManual}
                placeholder="Otro %"
                style={textInputStyle()}
              />
            </div>
            <div style={{ flex: 1 }}>
              <MoneyInput
                value={form.tarjetaMonto}
                onChange={setTarjetaMontoManual}
                placeholder="Monto ($)"
                style={textInputStyle()}
              />
            </div>
          </div>
          {payableCards.length > 1 && (
            <div>
              <div style={fieldLabelStyle}>¿A QUÉ DEUDA VA ESTO?</div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => setTarjetaCardId('')}
                  style={{
                    padding: '9px 14px',
                    borderRadius: 20,
                    fontSize: 13,
                    fontWeight: 700,
                    cursor: 'pointer',
                    background: !form.tarjetaCardId ? 'var(--text)' : 'var(--input-bg)',
                    color: !form.tarjetaCardId ? 'var(--page-bg)' : 'var(--text)',
                    border: 'none',
                  }}
                >
                  Automático ({METHODS.find((m) => m.key === debtMethod)?.label})
                </button>
                {payableCards.map((c) => {
                  const active = form.tarjetaCardId === c.id;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setTarjetaCardId(c.id)}
                      style={{
                        padding: '9px 14px',
                        borderRadius: 20,
                        fontSize: 13,
                        fontWeight: 700,
                        cursor: 'pointer',
                        background: active ? 'var(--text)' : 'var(--input-bg)',
                        color: active ? 'var(--page-bg)' : 'var(--text)',
                        border: 'none',
                      }}
                    >
                      {c.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          <div style={{ background: 'var(--input-bg)', borderRadius: 14, padding: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
              <span style={{ color: 'var(--text-secondary)', fontWeight: 700 }}>Ahorro</span>
              <span style={{ fontWeight: 700, color: 'var(--text)' }}>{fmt(ahorroMonto, currency)}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
              <span style={{ color: 'var(--accent-text)', fontWeight: 700 }}>Deudas</span>
              <span style={{ fontWeight: 700, color: 'var(--accent-text)' }}>{fmt(tarjetaMonto, currency)}</span>
            </div>
          </div>
          {tarjetaMonto > 0 && (
            <div style={{ background: 'var(--input-bg)', borderRadius: 14, padding: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-secondary)', letterSpacing: '0.03em' }}>
                {form.esFuturo
                  ? 'SE ABONARÁ CUANDO LO CONFIRMES'
                  : form.tarjetaCardId
                    ? 'SE ABONARÁ A LA DEUDA ELEGIDA'
                    : `SE ABONARÁ AUTOMÁTICO · ${METHODS.find((m) => m.key === debtMethod)?.label.toUpperCase()}`}
              </div>
              {debtWaterfall.allocations.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  {form.tarjetaCardId ? 'Esa deuda ya no tiene saldo pendiente.' : 'No tienes deudas pendientes.'}
                </div>
              ) : (
                debtWaterfall.allocations.map((a) => (
                  <div key={a.cardId} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
                    <span style={{ color: 'var(--text)' }}>{a.name}</span>
                    <span style={{ fontWeight: 700, color: 'var(--text)' }}>{fmt(a.amount, currency)}</span>
                  </div>
                ))
              )}
              {debtWaterfall.leftover > 0 && (
                <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                  {form.tarjetaCardId
                    ? `Sobran ${fmt(debtWaterfall.leftover, currency)} porque superan el saldo de esa deuda. Ese monto se queda como disponible, no se resta de tus cuentas.`
                    : `Sobran ${fmt(debtWaterfall.leftover, currency)} sin deudas a las que aplicarlos. Ese monto se queda como disponible, no se resta de tus cuentas.`}
                </div>
              )}
            </div>
          )}
          {overAllocated && <div style={{ fontSize: 12, color: 'var(--danger-text)' }}>La suma no puede superar lo ganado.</div>}
          <div style={{ display: 'flex', gap: 10 }}>
            <button type="button" onClick={() => setStep(2)} style={{ ...secondaryButtonStyle, flex: 1 }}>
              Atrás
            </button>
            <button type="button" onClick={goStep4} disabled={overAllocated} style={{ ...primaryButtonStyle(overAllocated), flex: 2 }}>
              Continuar
            </button>
          </div>
        </div>
      )}

      {step === 4 && (
        <div style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ fontWeight: 800, fontSize: 16, color: 'var(--text)' }}>Resumen</div>
          <div style={{ background: 'var(--input-bg)', borderRadius: 16, padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
              <span style={{ color: 'var(--text-secondary)' }}>Total ganado</span>
              <span style={{ fontWeight: 700, color: 'var(--text)' }}>{fmt(regAmount, currency)}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
              <span style={{ color: 'var(--text-secondary)' }}>Ahorro</span>
              <span style={{ fontWeight: 700, color: 'var(--text)' }}>{fmt(ahorroMonto, currency)}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
              <span style={{ color: 'var(--text-secondary)' }}>Deudas</span>
              <span style={{ fontWeight: 700, color: 'var(--text)' }}>{fmt(tarjetaAplicado, currency)}</span>
            </div>
            {tarjetaAplicado < tarjetaMonto && (
              <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                De los {fmt(tarjetaMonto, currency)} que separaste, {fmt(tarjetaMonto - tarjetaAplicado, currency)} no tenían deuda a la cual aplicarse y quedan disponibles.
              </div>
            )}
          </div>
          <div style={{ background: 'var(--accent-soft-bg)', borderRadius: 16, padding: 16 }}>
            <div style={labelStyle}>DISPONIBLE PARA GASTAR</div>
            <div style={{ fontWeight: 800, fontSize: 32, color: 'var(--text)', marginTop: 6, letterSpacing: '-0.02em' }}>
              {fmt(regAmount - ahorroMonto - tarjetaAplicado, currency)}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 10 }}>
            <button type="button" onClick={() => setStep(3)} style={{ ...secondaryButtonStyle, flex: 1 }}>
              Atrás
            </button>
            <button type="button" onClick={handleSave} style={{ ...primaryButtonStyle(), flex: 2 }}>
              Guardar
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
