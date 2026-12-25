package ch.batzio.app.ui.components

import ch.batzio.app.core.FieldDef
import ch.batzio.app.core.Fmt
import ch.batzio.app.core.L
import ch.batzio.app.core.arr
import ch.batzio.app.core.bool
import ch.batzio.app.core.display
import ch.batzio.app.core.isNull
import ch.batzio.app.core.num
import ch.batzio.app.core.str
import kotlinx.serialization.json.JsonElement

typealias Labels = Map<String, Map<String, String>>

/** How a field's value reads on screen (same rules as the web cells). */
object FieldText {
    fun text(field: FieldDef, value: JsonElement?, labels: Labels = emptyMap()): String {
        if (value.isNull) return ""
        return when (field.type) {
            "money" -> Fmt.amount(value.num)
            "decimal" -> Fmt.number(value.num)
            "percent" -> Fmt.percent(value.num)
            "int" -> if (field.format == "duration") Fmt.duration(value.num) else value.str ?: ""
            "date" -> Fmt.date(value.str)
            "datetime" -> Fmt.dateTime(value.str)
            "boolean" -> if (value.bool == true) L("Yes") else L("No")
            "enum" -> field.option(value)?.label ?: value.display
            "ref" -> value.str?.let { labels[field.name]?.get(it) ?: "#$it" } ?: ""
            "tags" -> (value.arr ?: emptyList()).mapNotNull { it.str }.joinToString(", ") { labels[field.name]?.get(it) ?: "#$it" }
            "json" -> ""
            else -> value.display
        }
    }

    fun isEmpty(value: JsonElement?): Boolean = value.isNull || value.display.isEmpty() && value.arr.isNullOrEmpty() && value.num == null

    /** Fields grouped under their section's title; a section runs until the next one starts. */
    fun sections(fields: List<FieldDef>, shown: (FieldDef) -> Boolean): List<Pair<String?, List<FieldDef>>> {
        var title: String? = null
        return fields.map { f -> title = f.section ?: title; title to f }.filter { shown(it.second) }.groupBy({ it.first }, { it.second }).toList()
    }
}
