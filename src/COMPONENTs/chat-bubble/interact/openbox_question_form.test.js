import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import OpenboxQuestionForm from "./openbox_question_form";
const fields=[
 {key:"one",kind:"single",title:"One",description:"",required:true,options:[{value:"__other__",label:"Other",description:""}],custom_for:null},
 {key:"many",kind:"multi",title:"Many",description:"",required:true,options:[{value:"x",label:"X",description:""},{value:"y",label:"Y",description:""}],custom_for:null},
 {key:"note",kind:"text",title:"Note",description:"",required:false,options:[],custom_for:"one"},
];
test("edits accessible fields locally and sends one complete native answer",()=>{
 const submit=jest.fn();render(<OpenboxQuestionForm config={{id:'q',message:'Question',fields}} onSubmit={submit} isDark />);
 expect(screen.getByRole('button',{name:'Submit answers'})).toBeDisabled();
 fireEvent.click(screen.getByRole('radio',{name:'Other'}));fireEvent.click(screen.getByRole('checkbox',{name:'X'}));fireEvent.click(screen.getByRole('checkbox',{name:'Y'}));
 fireEvent.change(screen.getByRole('textbox',{name:'Note'}),{target:{value:'note'}});
 expect(submit).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:'Submit answers'}));
 expect(submit).toHaveBeenCalledWith({action:'accept',answers:{one:'__other__',many:['x','y'],note:'note'}});
 expect(screen.getAllByRole('button',{name:/submit/i})).toHaveLength(1);
});
test('skip and cancel remain distinct',()=>{
 const submit=jest.fn();render(<OpenboxQuestionForm config={{id:'q',fields}} onSubmit={submit} />);
 fireEvent.click(screen.getByRole('button',{name:'Skip'}));fireEvent.click(screen.getByRole('button',{name:'Cancel'}));
 expect(submit.mock.calls).toEqual([[{action:'decline',answers:{}}],[{action:'cancel',answers:{}}]]);
});
