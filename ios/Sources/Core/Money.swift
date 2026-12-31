import Foundation

/// Amounts are whole cents everywhere, as in the web app (src/domain/money.ts).
/// Every currency a game can use has two decimals.
enum Money {
    /// Far above any real entry: past this, Siri misheard or a finger slipped.
    static let mostCents = 100_000_000

    /// "$40", or "$12.50" when there are cents.
    static func text(_ cents: Int, _ currency: String, locale: Locale = .current) -> String {
        let style = Decimal.FormatStyle.Currency(code: currency, locale: locale)
        return (Decimal(cents) / 100).formatted(style.precision(.fractionLength(cents % 100 == 0 ? 0 : 2)))
    }

    /// Cents for a spoken or typed amount, or nil for one no entry can have.
    static func cents(_ amount: Double) -> Int? {
        guard amount.isFinite, amount >= 0 else { return nil }
        let cents = (amount * 100).rounded()
        return cents <= Double(mostCents) ? Int(cents) : nil
    }

    /// Cents for what was typed: "40", "12.5" or "12,50", with or without a symbol.
    static func cents(typed: String) -> Int? {
        let digits = typed.trimmingCharacters(in: CharacterSet(charactersIn: "$€£₹ \u{a0}")).replacingOccurrences(of: ",", with: ".")
        guard digits.wholeMatch(of: /\d+(\.\d{0,2})?|\.\d{1,2}/) != nil, let amount = Double("0" + digits) else { return nil }
        return cents(amount)
    }
}
