#!/bin/bash
# Самотест линтера: золотые фикстуры проходят, негативная — падает с ожидаемыми кодами.
# Запуск из корня репозитория: bash skills/bft-writer/scripts/test-bft-lint.sh
set -u

LINT="skills/bft-writer/scripts/bft-lint.py"
GOLDEN=(
  "skills/bft-fast/examples/golden_document.md"
  "skills/bft-deep-swarm/examples/golden_deep_document.md"
)
BROKEN="skills/bft-writer/scripts/fixtures/broken_document.md"
BROKEN_FAST="skills/bft-writer/scripts/fixtures/broken_fast_document.md"
# Коды, которые негативная deep-фикстура обязана поднять. Пропал код — линтер ослаб.
EXPECTED_CODES=(BD003 HD002 HD003 HD004 HD006 CT006 TB001 TB002 TB003 DP001 CN001 CN002 CN006 LK001 LK002 MK001 LN001 LN002 SR001 SR002)
# Коды стадии fast: на deep они не срабатывают по определению, нужна своя фикстура.
EXPECTED_FAST_CODES=(BD001 CN010 HD004 HD007 HD008)
# Граф трассировки, якоря, риски и высота (stage: deep; план качества C2, C5, C6, C7).
BROKEN_TRACE="skills/bft-writer/scripts/fixtures/broken_trace_document.md"
EXPECTED_TRACE_CODES=(TR001 TR002 TR003 TR004 RK002 AN001 AN002 AN003 AN004 DP006)

fails=0

for doc in "${GOLDEN[@]}"; do
  if out=$(python3 "$LINT" "$doc" 2>&1) && [ -z "${out##*OK*}" ]; then
    echo "ok    golden $doc"
  else
    echo "FAIL  golden $doc — линтер отклонил эталон:"
    echo "$out" | sed 's/^/        /'
    fails=$((fails + 1))
  fi
done

# Ссылка на стандарт СТ-MB-02 не содержит отдельного ключа трекера MB-02.
doc=$(mktemp)
cp "${GOLDEN[1]}" "$doc"
printf '\nСтандарт СТ-MB-02. Инициатива INI-177. Задача MB-02.\n' >> "$doc"
refs=$(python3 "$LINT" "$doc" | grep -c ' LN001 ')
rm -f "$doc"
if [ "$refs" -ne 1 ]; then
  echo "FAIL  LN001: ожидался один голый ключ, получено $refs"
  fails=$((fails + 1))
fi

broken_out=$(python3 "$LINT" "$BROKEN" 2>&1)
broken_rc=$?
if [ "$broken_rc" -eq 0 ]; then
  echo "FAIL  broken $BROKEN — линтер вернул 0 на заведомо сломанном документе"
  fails=$((fails + 1))
else
  echo "ok    broken $BROKEN — код выхода $broken_rc"
fi

for code in "${EXPECTED_CODES[@]}"; do
  if echo "$broken_out" | grep -q " $code "; then
    echo "ok    код $code поднят"
  else
    echo "FAIL  код $code не поднят на негативной фикстуре"
    fails=$((fails + 1))
  fi
done

fast_out=$(python3 "$LINT" "$BROKEN_FAST" 2>&1)
fast_rc=$?
if [ "$fast_rc" -eq 0 ]; then
  echo "FAIL  broken-fast $BROKEN_FAST — линтер вернул 0 на заведомо сломанном fast-документе"
  fails=$((fails + 1))
else
  echo "ok    broken-fast $BROKEN_FAST — код выхода $fast_rc"
fi

for code in "${EXPECTED_FAST_CODES[@]}"; do
  if echo "$fast_out" | grep -q " $code "; then
    echo "ok    код $code поднят (fast)"
  else
    echo "FAIL  код $code не поднят на fast-фикстуре"
    fails=$((fails + 1))
  fi
done

trace_out=$(python3 "$LINT" "$BROKEN_TRACE" 2>&1)
if [ $? -eq 0 ]; then
  echo "FAIL  broken-trace $BROKEN_TRACE — линтер вернул 0 на заведомо сломанном документе"
  fails=$((fails + 1))
fi
for code in "${EXPECTED_TRACE_CODES[@]}"; do
  if echo "$trace_out" | grep -q " $code "; then
    echo "ok    код $code поднят (трассировка/якоря)"
  else
    echo "FAIL  код $code не поднят на фикстуре трассировки"
    fails=$((fails + 1))
  fi
done

if [ "$fails" -eq 0 ]; then
  # Промт доработки обязан нести шаг пересборки страницы (ЗМ-046): без него PO
# читает прошлую версию, а его замечания приходят повторно.
for g in skills/bft-fast/examples/golden_document.md skills/bft-deep-swarm/examples/golden_deep_document.md; do
  if grep -q "ПОСЛЕ СОХРАНЕНИЯ" "$g" && grep -q "bft-html-export.py" "$g"; then
    echo "ok    промт в $(basename "$g") требует пересобрать страницу"
  else
    echo "FAIL  в $(basename "$g") нет шага пересборки страницы"
    fails=$((fails + 1))
  fi
done

echo "Все проверки пройдены."
  exit 0
fi
echo "Провалов: $fails"
exit 1
