//! Runs the small analysis models for the web view, which often gets only one processor thread.
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use ort::session::{Session, SessionInputValue};
use ort::value::TensorRef;
use serde::{Deserialize, Serialize};

#[derive(Default)]
pub struct Pool(Mutex<HashMap<String, Arc<Mutex<Session>>>>);

#[derive(Serialize)]
pub struct Names {
    inputs: Vec<String>,
    outputs: Vec<String>,
}
#[derive(Serialize, Deserialize)]
pub struct Shape {
    pub name: String,
    pub dims: Vec<usize>,
}

impl Pool {
    pub fn open(&self, id: &str, bytes: impl FnOnce() -> Result<Vec<u8>, String>) -> Result<Names, String> {
        let mut pool = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if !pool.contains_key(id) {
            pool.insert(id.into(), Arc::new(Mutex::new(crate::engine::small(&bytes()?)?)));
        }
        let s = pool[id].lock().unwrap_or_else(|e| e.into_inner());
        Ok(Names { inputs: s.inputs().iter().map(|i| i.name().to_string()).collect(), outputs: s.outputs().iter().map(|o| o.name().to_string()).collect() })
    }
    pub fn close(&self, id: &str) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).remove(id);
    }

    /// `data` holds the inputs one after another as 32-bit floats. The answer is a length, a JSON list of
    /// shapes padded to four bytes, and the outputs in the same form.
    pub fn run(&self, id: &str, shapes: &[Shape], data: &[u8]) -> Result<Vec<u8>, String> {
        let s = self.0.lock().unwrap_or_else(|e| e.into_inner()).get(id).cloned().ok_or("The model is not loaded.")?;
        let floats: Vec<f32> = data.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
        let mut at = 0usize;
        let mut feeds: Vec<(String, SessionInputValue)> = vec![];
        for s in shapes {
            let n = s.dims.iter().try_fold(1usize, |a, d| a.checked_mul(*d)).ok_or("bad shape")?;
            let x = at.checked_add(n).and_then(|end| floats.get(at..end)).ok_or("The input is too short.")?;
            at += n;
            feeds.push((s.name.clone(), TensorRef::from_array_view((s.dims.clone(), x)).map_err(|e| e.to_string())?.into()));
        }
        let mut s = s.lock().unwrap_or_else(|e| e.into_inner());
        let out = s.run(feeds).map_err(|e| e.to_string())?;
        let (mut meta, mut body) = (vec![], vec![]);
        for (name, v) in out.iter() {
            let (dims, x) = v.try_extract_tensor::<f32>().map_err(|e| e.to_string())?;
            meta.push(Shape { name: name.to_string(), dims: dims.iter().map(|d| *d as usize).collect() });
            body.extend(x.iter().flat_map(|f| f.to_le_bytes()));
        }
        let mut json = serde_json::to_vec(&meta).map_err(|e| e.to_string())?;
        json.resize(json.len().div_ceil(4) * 4, b' ');
        let mut all = (json.len() as u32).to_le_bytes().to_vec();
        all.append(&mut json);
        all.append(&mut body);
        Ok(all)
    }
}
