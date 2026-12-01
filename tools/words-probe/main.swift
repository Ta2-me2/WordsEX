import AVFoundation
import Foundation

// Читает .wordspack настоящим кодом Words: тот же разбор и тот же план импорта, что в приложении.
guard CommandLine.arguments.count == 2 else {
    print("нужен путь к .wordspack")
    exit(2)
}
let url = URL(fileURLWithPath: CommandLine.arguments[1])

do {
    let archive = try ZipArchive(url: url)
    let data = try archive.read(WordsPackage.manifestName)
    do {
        _ = try WordsPackage.decoder.decode(PackageManifest.self, from: data)
    } catch {
        // Words покажет только «words.json is not readable», здесь видно поле.
        print("РАЗБОР:", error)
    }
    let package = try WordsPackage(reading: url)

    var library = Library()
    library.upsert(LanguageProfile(name: "English", learningCode: "en", nativeCode: "ru"))
    let destinations = Dictionary(uniqueKeysWithValues: package.manifest.profiles.map {
        ($0.id, PackageImport.suggestedDestination(for: $0, in: library))
    })
    let plan = PackageImport.plan(
        package.manifest,
        into: library,
        destinations: destinations,
        mediaInPackage: package.mediaFiles
    )

    func deckName(_ id: UUID?) -> String {
        plan.decks.first { $0.id == id }?.name ?? "—"
    }

    print("формат \(package.manifest.format), \(package.manifest.createdBy)")
    print("новых профилей: \(plan.profiles.count), дублей: \(plan.duplicates), файлов: \(plan.media.count)")
    for deck in plan.decks {
        print("колода «\(deck.name)» в «\(deckName(deck.parentID))»")
    }
    for entry in plan.entries {
        print("слово «\(entry.term)» = «\(entry.meaning)», колода «\(deckName(entry.deckID))»,",
              "пример «\(entry.example)» / «\(entry.exampleTranslation)»,",
              "audio \(entry.audio?.file ?? "—"), exampleAudio \(entry.exampleAudio?.file ?? "—"),",
              "note \(entry.note.debugDescription),",
              "kind \(entry.kind?.rawValue ?? "—"), source \(entry.source?.label ?? "—"), ссылка \(entry.source?.link?.absoluteString ?? "—")")
    }

    // Второй импорт того же файла в профиль, где первый уже лёг: Words не должен ничего добавлять.
    var imported = library
    plan.decks.forEach { imported.upsert($0) }
    plan.entries.forEach { imported.upsert($0) }
    let again = PackageImport.plan(
        package.manifest,
        into: imported,
        destinations: destinations,
        mediaInPackage: package.mediaFiles
    )
    print("повторный импорт: новых \(again.entries.count), колод \(again.decks.count), дополнить \(again.updates.count), дублей \(again.duplicates)")

    var problems: [String] = []
    if !again.isEmpty { problems.append("повторный импорт что-то меняет") }
    if plan.profiles.count != 0 { problems.append("профиль en→ru не найден") }
    // Запись без значения Words нарочно не берёт (`Plan.incomplete`): фраза, у которой нет перевода.
    let noMeaning = package.manifest.entries.count {
        $0.meaning.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
    if noMeaning > 0 { print("без значения, Words не возьмёт: \(noMeaning)") }
    if plan.incomplete != noMeaning || plan.entries.count + noMeaning != package.manifest.entries.count {
        problems.append("часть слов не попала в план")
    }
    if plan.entries.contains(where: { $0.deckID == nil }) { problems.append("слово без колоды") }
    let pointed = Set(package.manifest.entries.flatMap(\.mediaFiles))
    if pointed != package.mediaFiles { problems.append("файл из words.json не найден в zip") }
    for file in package.mediaFiles.sorted() {
        guard let data = package.media(file), data.count > 0 else {
            problems.append("пустой файл \(file)")
            continue
        }
        // Тем же проигрывателем, что играет Words.
        if let player = try? AVAudioPlayer(data: data), player.duration >= 0.5 {
            print(String(format: "аудио %@: %.2f с", file, player.duration))
        } else {
            problems.append("звук \(file) не открылся или короче 0,5 с")
        }
    }

    if problems.isEmpty {
        print("OK")
    } else {
        print("ОШИБКИ:", problems.joined(separator: "; "))
        exit(1)
    }
} catch {
    print("ОТКЛОНЁН:", error)
    exit(1)
}
