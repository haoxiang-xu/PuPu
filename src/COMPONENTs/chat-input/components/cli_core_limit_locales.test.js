import en from "../../../locales/en.json";
import zhCN from "../../../locales/zh-CN.json";
import zhTW from "../../../locales/zh-TW.json";
import ja from "../../../locales/ja.json";
import ko from "../../../locales/ko.json";
import es from "../../../locales/es.json";
import fr from "../../../locales/fr.json";
import de from "../../../locales/de.json";
import it from "../../../locales/it.json";
import ptBR from "../../../locales/pt-BR.json";
import ru from "../../../locales/ru.json";

test.each([en,zhCN,zhTW,ja,ko,es,fr,de,it,ptBR,ru])("CLI Core description identifies the five admitted tools", locale => {
 const description=locale.chat.attach.cli_core_limit;
 expect(typeof description).toBe("string");
 for(const name of ["read","write","edit","glob","grep"]) expect(description).toContain(name);
});
