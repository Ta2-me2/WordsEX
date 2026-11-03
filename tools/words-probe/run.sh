#!/bin/zsh
# Собирает читатель из исходников ../Words и прогоняет через него эталон и образцы пакетов.
# Нужны Xcode и соседняя папка Words. В `npm run check` не входит: занимает около 40 с.
set -e
root=$(cd "$(dirname "$0")/../.." && pwd)
words="$root/../Words"
out="$root/.output/words-probe"
mkdir -p "$out"

cd "$words/Tests"
swiftc -swift-version 6 -default-isolation MainActor -Onone \
  ../Words/Model/*.swift \
  ../Words/Scheduling/*.swift \
  ../Words/Persistence/*.swift \
  ../Words/Anki/*.swift \
  ../Words/Exchange/*.swift \
  ../Words/DesignSystem/DueText.swift \
  ../Words/Features/Study/StudySession.swift \
  ../Words/Features/Games/Dictation/DictationSession.swift \
  ../Words/Features/Library/WordRow.swift ../Words/DesignSystem/Palette.swift \
  ../Words/Features/Intro/Greeting/Greetings.swift \
  "$root/tools/words-probe/main.swift" -o "$out/read"

# Без аргументов — эталон и образцы; с аргументами — переданные пакеты.
files=("$@")
if [ ${#files} -eq 0 ]; then
  files=("$root/tests/fixtures/words-etalon.wordspack" "$root"/.output/wordspack/*.wordspack)
fi
for file in "${files[@]}"; do
  echo "## ${file:t}"
  "$out/read" "$file"
done
