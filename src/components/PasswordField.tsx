import { useId, useState } from "react";

interface PasswordFieldProps {
  label: string;
  hint: string;
  value: string;
  onChange: (value: string) => void;
}

/** 表示と非表示を切り替えられるパスワード入力欄 */
function PasswordField({ label, hint, value, onChange }: PasswordFieldProps) {
  const id = useId();
  const [isVisible, setIsVisible] = useState(false);

  return (
    <div>
      <label
        htmlFor={id}
        className="text-sm font-medium text-plate-700 dark:text-plate-200"
      >
        {label}
      </label>
      <div className="mt-1.5 flex items-center rounded-xl border border-plate-300 bg-white pr-1.5 focus-within:border-amber-500 dark:border-plate-600 dark:bg-plate-800">
        <input
          id={id}
          type={isVisible ? "text" : "password"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-describedby={`${id}-hint`}
          className="min-w-0 flex-1 bg-transparent px-3.5 py-2.5 text-sm text-plate-900 outline-none dark:text-plate-100"
        />
        <button
          type="button"
          onClick={() => setIsVisible((prev) => !prev)}
          aria-pressed={isVisible}
          aria-label="パスワードを表示"
          className="shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-medium text-plate-600 transition-colors hover:bg-plate-100 focus-visible:outline-2 focus-visible:outline-amber-500 dark:text-plate-300 dark:hover:bg-plate-700"
        >
          {isVisible ? "隠す" : "表示"}
        </button>
      </div>
      <p
        id={`${id}-hint`}
        className="mt-1.5 text-xs text-plate-500 dark:text-plate-400"
      >
        {hint}
      </p>
    </div>
  );
}

export default PasswordField;
