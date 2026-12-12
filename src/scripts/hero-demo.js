(function(){
  const form=document.getElementById('concept-demo-form');
  if(!form)return;
  form.addEventListener('submit',function(event){
    event.preventDefault();
    const email=form.elements.email;
    if(!email.reportValidity())return;
    try{sessionStorage.setItem('truffl_demo_email',email.value.trim());}catch{}
    location.assign('/contact');
  });
})();
