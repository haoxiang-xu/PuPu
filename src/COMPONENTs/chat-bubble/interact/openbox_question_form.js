import { useState } from "react";
import Button from "../../../BUILTIN_COMPONENTs/input/button";
import { TextField } from "../../../BUILTIN_COMPONENTs/input/textfield";

// Native inputs edit one local draft; the Host receives exactly one whole-form
// answer, never an approval decision. Native option values are kept verbatim.
export default function OpenboxQuestionForm({ config, onSubmit, isDark, disabled }) {
  const [answers, setAnswers] = useState({});
  const fields = Array.isArray(config?.fields) ? config.fields : [];
  const complete = fields.every(field => !field.required || (field.kind === "multi"
    ? Array.isArray(answers[field.key]) && answers[field.key].length > 0
    : typeof answers[field.key] === "string" && answers[field.key].length > 0));
  const stage = (key, value) => setAnswers(previous => ({ ...previous, [key]: value }));
  const foreground = isDark ? "rgba(255,255,255,0.90)" : "rgba(0,0,0,0.85)";
  const muted = isDark ? "rgba(255,255,255,0.65)" : "rgba(0,0,0,0.62)";
  const buttonStyle = { fontSize:11.5, borderRadius:6, paddingVertical:5, paddingHorizontal:10 };
  const renderField = field => {
    if (field.kind === "text") return <div key={field.key} style={{display:"grid",gap:4}}>
      <label style={{color:foreground,fontSize:12}}>{field.title || field.key}{field.required ? " *" : ""}</label>
      {field.description && <span style={{color:muted,fontSize:11}}>{field.description}</span>}
      <TextField aria_label={field.title || field.key} value={answers[field.key] || ""} set_value={value => stage(field.key,value)} disabled={disabled} />
    </div>;
    const selected = field.kind === "multi" ? (answers[field.key] || []) : answers[field.key];
    return <fieldset key={field.key} style={{border:0,padding:0,margin:0,minWidth:0,display:"grid",gap:3,color:foreground}}>
      <legend style={{fontSize:12,padding:0,marginBottom:3}}>{field.title || field.key}{field.required ? " *" : ""}</legend>
      {field.description && <span style={{color:muted,fontSize:11}}>{field.description}</span>}
      {field.options.map((option,index) => {
        const checked = field.kind === "multi" ? selected.includes(option.value) : selected === option.value;
        return <label key={`${field.key}-${index}`} style={{display:"flex",alignItems:"center",gap:7,fontSize:12,cursor:disabled ? "default" : "pointer"}}>
          <input type={field.kind === "multi" ? "checkbox" : "radio"} name={`question-${config.id}-${field.key}`} checked={checked} disabled={disabled}
            onChange={() => stage(field.key, field.kind === "multi" ? (checked ? selected.filter(value => value !== option.value) : [...selected,option.value]) : option.value)} />
          <span>{option.label}{option.description && <span style={{color:muted}}> — {option.description}</span>}</span>
        </label>;
      })}
    </fieldset>;
  };
  return <div style={{display:"grid",gap:10,color:foreground}}>
    {config?.message && <div style={{fontSize:12}}>{config.message}</div>}
    {fields.filter(field => !field.custom_for || !fields.some(parent => parent.key === field.custom_for)).map(field => <div key={field.key} style={{display:"grid",gap:6}}>
      {renderField(field)}
      {fields.filter(extra => extra.custom_for === field.key).map(extra => <div key={extra.key} style={{paddingLeft:18}}>{renderField(extra)}</div>)}
    </div>)}
    <div style={{display:"flex",flexWrap:"wrap",gap:6}}>
      <Button label="Submit answers" disabled={disabled || !complete} onClick={() => onSubmit({action:"accept",answers})} style={buttonStyle} />
      <Button label="Skip" disabled={disabled} onClick={() => onSubmit({action:"decline",answers:{}})} style={buttonStyle} />
      <Button label="Cancel" disabled={disabled} onClick={() => onSubmit({action:"cancel",answers:{}})} style={buttonStyle} />
    </div>
  </div>;
}
